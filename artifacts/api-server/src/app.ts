import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { corsOptions } from "./lib/cors-policy";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { rateLimit } from "./lib/rate-limit";

const app: Express = express();

app.disable("x-powered-by");
// On Cloud Functions the connection comes from Google's front end, and X-Forwarded-For ends with the
// address it saw. Firebase Hosting replaces any X-Forwarded-For the client sent and adds its own hop
// (from Google's 66.249.64.0/19) after the client's address. Only those hops are trusted, so a forged
// X-Forwarded-For sent straight to the function URL sits before the real address and is ignored, and
// rate limits count the real client (checked against live requests, 19 Dec 2026).
export function trustedProxyHop(addr: string, index: number) {
  if (index === 0) return true;
  const v4 = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  const parts = v4.split(".").map((part) => Number(part));
  return parts.length === 4 && parts[0] === 66 && parts[1] === 249 && parts[2]! >= 64 && parts[2]! <= 95;
}
if (process.env["K_SERVICE"]) app.set("trust proxy", trustedProxyHop);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          // Email links carry a signed token in the path: kept out of the logs.
          url: req.url?.split("?")[0]?.replace(/\/email\/([a-z])\/[^/]+/, "/email/$1/:token"),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use(cors(corsOptions));
app.use(rateLimit({ windowMs: 60_000, max: 240 }));
// PDF imports arrive base64-encoded (8 MB file ≈ 11 MB body).
// The raw body is kept for webhook signature checks (Razorpay signs the exact bytes).
// On Cloud Functions the body arrives already parsed, with req.rawBody set.
app.use(express.json({ limit: "12mb", verify: (req, _res, buf) => { (req as Request & { rawBody?: Buffer }).rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.type === "entity.too.large") return res.status(413).json({ error: "too_large", message: "That upload is too large." });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "bad_json", message: "Request could not be read." });
  // A known refusal with its own status and message (e.g. an admin page too heavy for this many accounts).
  const known = err as Error & { status?: number; code?: string };
  if (known.status && known.status < 500 || known.status === 503) return res.status(known.status!).json({ error: known.code ?? "refused", message: err.message });
  logger.error({ err: err.message }, "Unhandled error");
  return res.status(500).json({ error: "server_error", message: "Something went wrong on our side. Try again." });
});

export default app;
