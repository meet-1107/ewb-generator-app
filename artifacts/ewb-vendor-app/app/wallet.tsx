import { Redirect } from 'expo-router';

/** The wallet gave way to subscription plans. Older notifications and links (ewayeasy://wallet) still come here. */
export default function WalletRoute() {
  return <Redirect href="/subscription" />;
}
