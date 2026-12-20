import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, TextBlock } from '@/components/AppUI';
import { EWB_PORTAL_URL } from '@/components/EwbLoginGuide';
import { useColors } from '@/hooks/useColors';
import { GSP_NAME } from '@/lib/ewb-guide';

/**
 * The API-login workflow as 8 HD frames (intro, the 6 marked portal steps, done), each with its
 * step text drawn on it, played like a short video with back / play-pause / next. The same frames
 * make the shareable GIF (assets/images/ewb-guide/api-login-guide.gif); both are built from the
 * marked screenshots by scripts outside the app (frame.html + make.mjs).
 */
const FRAMES = [
  require('@/assets/images/ewb-guide/frames/frame-0.png'),
  require('@/assets/images/ewb-guide/frames/frame-1.png'),
  require('@/assets/images/ewb-guide/frames/frame-2.png'),
  require('@/assets/images/ewb-guide/frames/frame-3.png'),
  require('@/assets/images/ewb-guide/frames/frame-4.png'),
  require('@/assets/images/ewb-guide/frames/frame-5.png'),
  require('@/assets/images/ewb-guide/frames/frame-6.png'),
  require('@/assets/images/ewb-guide/frames/frame-7.png'),
];
/** Milliseconds each frame stays while playing: a little longer for the intro and the end. */
const FRAME_MS = (index: number) => (index === 0 || index === FRAMES.length - 1 ? 3000 : 2000);
/** The Hindi voice for each frame, made in ElevenLabs from docs/api-login-guide-voice-hindi.md. */
const VOICE = [
  require('@/assets/audio/ewb-guide/frame-0.mp3'),
  require('@/assets/audio/ewb-guide/frame-1.mp3'),
  require('@/assets/audio/ewb-guide/frame-2.mp3'),
  require('@/assets/audio/ewb-guide/frame-3.mp3'),
  require('@/assets/audio/ewb-guide/frame-4.mp3'),
  require('@/assets/audio/ewb-guide/frame-5.mp3'),
  require('@/assets/audio/ewb-guide/frame-6.mp3'),
  require('@/assets/audio/ewb-guide/frame-7.mp3'),
];
/** With the voice on: the next frame comes this long after a clip ends, or after this long at most. */
const VOICE_GAP_MS = 700;
const VOICE_MAX_MS = 35000;
const GIF_RATIO = 720 / 900;
/** Page padding (16 each side) and the box border; the content column is at most 720 wide. */
const GIF_INSET = 34;

/** The same steps as the frames (step i = frame i + 1), listed under the player so the whole workflow is on one screen. */
const WORKFLOW: { title: string; text: string }[] = [
  { title: 'Log in to the e-way bill portal', text: 'ewaybillgst.gov.in → your normal e-way bill username, password and captcha → Login.' },
  { title: 'Open Registration → For GSP', text: 'Left menu → Registration → For GSP.' },
  { title: 'Verify with OTP', text: 'Send OTP → enter the OTP sent to your registered mobile.' },
  { title: 'Choose our GSP', text: `Add/New → GSP → GSP Name: ${GSP_NAME}.` },
  { title: 'Create API username & password', text: 'Type 3 letters after the grey part (both boxes). New password, up to 15 characters (both boxes): write it down exactly.' },
  { title: 'Tap Add', text: 'The portal confirms the GSP. Note down the API username and password.' },
  { title: 'Enter it in E-Way Easy', text: 'Come back here, enter the API username and password, tap Save. We verify it with the portal.' },
];

/** A waving hand: a short wave, a pause, again. */
function Wave() {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const swing = (to: number) => Animated.timing(turn, { toValue: to, duration: 140, easing: Easing.inOut(Easing.quad), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([swing(1), swing(-1), swing(1), swing(-1), swing(0), Animated.delay(1400)]));
    loop.start();
    return () => loop.stop();
  }, [turn]);
  const rotate = turn.interpolate({ inputRange: [-1, 1], outputRange: ['-18deg', '18deg'] });
  return <Animated.Text style={{ fontSize: 34, transform: [{ rotate }] }} accessibilityElementsHidden>👋</Animated.Text>;
}

/** Fades and lifts its children in when first shown. */
function Rise({ delay = 0, children }: { delay?: number; children: React.ReactNode }) {
  const shown = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(shown, { toValue: 1, duration: 420, delay, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [shown, delay]);
  return <Animated.View style={{ opacity: shown, transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }}>{children}</Animated.View>;
}

/**
 * The setup block of the portal-login screen, in the order a new user needs it: how to make the API
 * login (the guide with the Hindi voice), the portal to make it on, then the button for someone who
 * already has one. `done` = the login is verified: a plain card with the guide and the portal only.
 */
export function ApiLoginHero({ onShowHow, onEnter, done }: { onShowHow: () => void; onEnter: () => void; done: boolean }) {
  const colors = useColors();
  const openPortal = () => void Linking.openURL(EWB_PORTAL_URL);
  if (done) {
    return (
      <View style={[styles.doneCard, { borderColor: colors.border, backgroundColor: colors.card }]}>
        <TextBlock size={15} weight="semibold">Need a new API login?</TextBlock>
        <Button title="How to create API username & password? Click here" icon="play-circle" onPress={onShowHow} testID="api-login-how" />
        <Button title="Open e-way bill portal" icon="external-link" variant="outline" onPress={openPortal} testID="api-login-portal" />
      </View>
    );
  }
  return (
    <LinearGradient colors={[colors.brand, colors.heroEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
      <Rise>
        <View style={styles.helloRow}>
          <TextBlock size={26} weight="bold" color="#ffffff">Hello Boss!</TextBlock>
          <Wave />
        </View>
      </Rise>
      <Rise delay={150}>
        <TextBlock size={17} weight="bold" color="#f2d48a">One-time setup to start generating e-way bills</TextBlock>
      </Rise>
      <Rise delay={300}>
        <TextBlock size={13} color="#e4efe9" style={{ lineHeight: 19 }}>
          Make an API username and password once on the e-way bill portal, in about 5 minutes. It is not your normal portal password.
        </TextBlock>
      </Rise>
      <Rise delay={450}>
        <View style={{ gap: 10 }}>
          <Pressable onPress={onShowHow} style={styles.howButton} accessibilityRole="button" testID="api-login-how">
            <Feather name="play-circle" size={20} color="#175b42" />
            <TextBlock size={15} weight="bold" color="#175b42" style={{ flex: 1 }}>How to create API username & password? Click here</TextBlock>
          </Pressable>
          <Pressable onPress={openPortal} style={styles.portalButton} accessibilityRole="link" testID="api-login-portal">
            <Feather name="external-link" size={18} color="#ffffff" />
            <TextBlock size={14} weight="semibold" color="#ffffff">Open e-way bill portal</TextBlock>
          </Pressable>
          <Pressable onPress={onEnter} style={styles.haveButton} accessibilityRole="button" testID="api-login-have">
            <Feather name="key" size={16} color="#ffffff" />
            <TextBlock size={14} weight="semibold" color="#ffffff">I have a username with _API_ — enter it</TextBlock>
          </Pressable>
        </View>
      </Rise>
      <Rise delay={600}>
        <TextBlock size={12} color="#cfe3da" style={{ textAlign: 'center' }}>Free credits after setup · password stored encrypted</TextBlock>
      </Rise>
    </LinearGradient>
  );
}

/** Plays the frames: tap the picture or play/pause to pause, back / next to step, tap the progress bar to jump. */
function GuidePlayer({ width, height, frame, setFrame }: { width: number; height: number; frame: number; setFrame: (next: number) => void }) {
  const colors = useColors();
  const [playing, setPlaying] = useState(true);
  // The Hindi voice: each frame stays until its clip ends. Turned off, the frames keep the fixed timing.
  const [voice, setVoice] = useState(true);
  const player = useAudioPlayer(VOICE[0]);
  /** The frame whose clip is in the player, and when it was put there (or restarted). */
  const loaded = useRef({ frame: 0, at: 0 });
  /** The last clip that played to its end; `finishes` counts them so the effect below runs. */
  const finished = useRef({ frame: -1, at: 0 });
  const [finishes, setFinishes] = useState(0);
  const last = FRAMES.length - 1;
  const clipEnded = () => finished.current.frame === loaded.current.frame && finished.current.at >= loaded.current.at;
  useEffect(() => {
    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => undefined);
    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (!status.didJustFinish) return;
      finished.current = { frame: loaded.current.frame, at: Date.now() };
      setFinishes((count) => count + 1);
    });
    return () => subscription.remove();
  }, [player]);
  // Voice off: each frame for a fixed time, as before.
  useEffect(() => {
    if (!playing || voice) return;
    const timer = setTimeout(() => setFrame((frame + 1) % FRAMES.length), FRAME_MS(frame));
    return () => clearTimeout(timer);
  }, [playing, voice, frame, setFrame]);
  // Voice on: this frame's clip, from the start on a new frame (or once it has ended), else on from where it paused.
  useEffect(() => {
    if (!voice || !playing) {
      player.pause();
      return;
    }
    if (loaded.current.frame !== frame) {
      player.replace(VOICE[frame]);
      loaded.current = { frame, at: Date.now() };
    } else if (clipEnded()) {
      void player.seekTo(0);
      loaded.current = { frame, at: Date.now() };
    }
    player.play();
  }, [voice, playing, frame, player]);
  // After the clip ends: the next frame a moment later; after the last one, stop.
  useEffect(() => {
    if (!finishes || !voice || !playing || loaded.current.frame !== frame || !clipEnded()) return;
    if (frame === last) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setFrame(frame + 1), VOICE_GAP_MS);
    return () => clearTimeout(timer);
  }, [finishes, voice, playing, frame, last, setFrame]);
  // Safety net: should a clip never report its end, move on anyway (longer than the longest clip).
  useEffect(() => {
    if (!voice || !playing || frame === last) return;
    const timer = setTimeout(() => setFrame(frame + 1), VOICE_MAX_MS);
    return () => clearTimeout(timer);
  }, [voice, playing, frame, last, setFrame]);
  const go = (next: number) => setFrame(Math.max(0, Math.min(FRAMES.length - 1, next)));
  /** Play again after the end starts from the beginning. */
  const toggle = () => {
    if (!playing && voice && frame === last && clipEnded()) setFrame(0);
    setPlaying(!playing);
  };
  const label = frame === 0 ? 'Intro' : frame === last ? 'Done' : `Step ${frame} of ${FRAMES.length - 2}`;
  return (
    <View style={{ gap: 10 }}>
      <Pressable onPress={toggle} accessibilityRole="button" accessibilityLabel={`${label}. ${playing ? 'Tap to pause' : 'Tap to play'}`}>
        <Image source={FRAMES[frame]} style={{ width, height }} resizeMode="contain" fadeDuration={0} />
        {!playing ? (
          <View style={styles.pausedBadge}>
            <Feather name="pause" size={14} color="#ffffff" />
            <TextBlock size={12} weight="bold" color="#ffffff">Paused · tap to play</TextBlock>
          </View>
        ) : null}
      </Pressable>
      {/* The frames are white pictures; the controls sit on the card colour so they read in both themes. */}
      <View style={[styles.controlBar, { backgroundColor: colors.card, borderTopColor: colors.border }]}>
      <View style={styles.progress}>
        {FRAMES.map((_, index) => (
          <Pressable
            key={index}
            onPress={() => go(index)}
            hitSlop={{ top: 10, bottom: 10 }}
            style={[styles.progressPart, { backgroundColor: index <= frame ? colors.primary : colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={index === 0 ? 'Go to intro' : index === last ? 'Go to the end' : `Go to step ${index}`}
          />
        ))}
      </View>
      <View style={styles.controls}>
        <Pressable onPress={() => go(frame - 1)} disabled={frame === 0} style={[styles.controlButton, { borderColor: colors.border, opacity: frame === 0 ? 0.4 : 1 }]} accessibilityRole="button" accessibilityLabel="Previous step">
          <Feather name="skip-back" size={20} color={colors.foreground} />
        </Pressable>
        <Pressable onPress={toggle} style={[styles.playButton, { backgroundColor: colors.brand }]} accessibilityRole="button" accessibilityLabel={playing ? 'Pause' : 'Play'}>
          <Feather name={playing ? 'pause' : 'play'} size={24} color="#ffffff" />
        </Pressable>
        <Pressable onPress={() => go(frame + 1)} disabled={frame === last} style={[styles.controlButton, { borderColor: colors.border, opacity: frame === last ? 0.4 : 1 }]} accessibilityRole="button" accessibilityLabel="Next step">
          <Feather name="skip-forward" size={20} color={colors.foreground} />
        </Pressable>
        <TextBlock size={13} weight="semibold" color={colors.mutedForeground} style={{ marginLeft: 6, flex: 1 }}>{label}</TextBlock>
        <Pressable onPress={() => setVoice(!voice)} style={[styles.controlButton, { borderColor: voice ? colors.primary : colors.border }]} accessibilityRole="button" accessibilityLabel={voice ? 'Turn off the Hindi voice' : 'Turn on the Hindi voice'} testID="api-login-voice">
          <Feather name={voice ? 'volume-2' : 'volume-x'} size={20} color={voice ? colors.primary : colors.mutedForeground} />
        </Pressable>
      </View>
      </View>
    </View>
  );
}

/** Full screen: the step player and, under it, every step of the workflow, then the two actions. */
export function ApiLoginWorkflow({ visible, onClose, onEnter }: { visible: boolean; onClose: () => void; onEnter: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // Exact pixel size: Android shows an animated GIF zoomed and cropped when the box is sized by
  // percentage + aspectRatio, so the whole frame (screenshot and step text) is fitted here.
  const { width: screen } = useWindowDimensions();
  const gifWidth = Math.min(screen, 720) - GIF_INSET;
  const gifHeight = Math.round(gifWidth / GIF_RATIO);
  // Frame shown by the player; the matching step in the list is highlighted and tapping it jumps there.
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (visible) setFrame(0);
  }, [visible]);
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
        <View style={[styles.modalTop, { borderBottomColor: colors.border }]}>
          <TextBlock size={16} weight="bold" style={{ flex: 1 }}>Create your API login</TextBlock>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close"><Feather name="x" size={22} color={colors.foreground} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24, maxWidth: 720, width: '100%', alignSelf: 'center' }}>
          <View style={[styles.gifBox, { borderColor: colors.border }]}>
            <GuidePlayer width={gifWidth} height={gifHeight} frame={frame} setFrame={setFrame} />
          </View>
          <TextBlock size={12} color={colors.mutedForeground}>A Hindi voice explains each step. Pause, go back or forward, or tap a step below. Tap the speaker to turn the voice off.</TextBlock>
          <View style={{ gap: 12 }}>
            {WORKFLOW.map((step, index) => (
              <Pressable
                key={step.title}
                onPress={() => setFrame(index + 1)}
                style={[styles.stepRow, frame === index + 1 ? { backgroundColor: colors.muted, borderRadius: 10 } : null]}
                accessibilityRole="button"
                accessibilityLabel={`Show step ${index + 1}: ${step.title}`}
              >
                <View style={[styles.stepNo, { backgroundColor: index === WORKFLOW.length - 1 ? '#b07d14' : colors.brand }]}>
                  <TextBlock size={13} weight="bold" color="#ffffff">{index + 1}</TextBlock>
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <TextBlock size={14} weight="semibold">{step.title}</TextBlock>
                  <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 18 }}>{step.text}</TextBlock>
                </View>
              </Pressable>
            ))}
          </View>
          <Button title="Open e-way bill portal" icon="external-link" variant="outline" onPress={() => void Linking.openURL(EWB_PORTAL_URL)} />
        </ScrollView>
        {/* Always in view: after the workflow, straight to entering the API username and password (once this screen has slid away). */}
        <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.background, paddingBottom: insets.bottom + 12 }]}>
          <Button title="Next: enter API username & password" icon="key" onPress={() => { onClose(); setTimeout(onEnter, 350); }} testID="api-login-workflow-enter" />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  hero: { borderRadius: 18, padding: 18, gap: 10, overflow: 'hidden' },
  helloRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  howButton: { backgroundColor: '#f2d48a', borderRadius: 12, paddingVertical: 13, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  haveButton: { borderRadius: 12, paddingVertical: 11, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)' },
  portalButton: { borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: 'rgba(255,255,255,0.14)' },
  doneCard: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 10 },
  modalTop: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1 },
  footer: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1 },
  pausedBadge: { position: 'absolute', top: 54, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  controlBar: { gap: 10, paddingTop: 10, borderTopWidth: 1 },
  progress: { flexDirection: 'row', gap: 4, paddingHorizontal: 12 },
  progressPart: { flex: 1, height: 5, borderRadius: 3 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingBottom: 12 },
  controlButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  playButton: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  gifBox: { borderWidth: 1, borderRadius: 14, overflow: 'hidden', backgroundColor: '#ffffff' },
  stepRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  stepNo: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
