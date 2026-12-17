const { withMainActivity } = require('expo/config-plugins');

const IMPORTS = ['import android.content.res.Configuration', 'import androidx.core.view.WindowCompat'];

const METHOD = `
  /**
   * Keeps the navigation bar (its buttons and contrast scrim) in step with the app's light/dark theme.
   * The in-app Appearance switch changes the activity's night mode (configChanges includes uiMode), and the
   * app can also open straight into its saved dark theme; React Native sets the bar only once at start, so
   * it is set again on every theme change, resume and focus. Added by plugins/with-nav-bar-theme.
   */
  private fun applyNavBarTheme() {
    val dark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !dark
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applyNavBarTheme()
    // Again once React Native has handled the change, in case it set the bar back.
    window.decorView.post { applyNavBarTheme() }
    window.decorView.postDelayed({ applyNavBarTheme() }, 400)
  }

  override fun onResume() {
    super.onResume()
    window.decorView.post { applyNavBarTheme() }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) applyNavBarTheme()
  }
`;

/** Adds the method (and its imports) to MainActivity.kt; running it again changes nothing. */
function addNavBarTheme(source) {
  if (source.includes('applyNavBarTheme')) return source;
  let out = source;
  for (const line of IMPORTS) {
    if (!out.includes(line)) out = out.replace(/^(package [^\n]*\n)/m, `$1${line}\n`);
  }
  const end = out.lastIndexOf('}');
  return `${out.slice(0, end).replace(/\s*$/, '\n')}${METHOD}}\n`;
}

module.exports = function withNavBarTheme(config) {
  return withMainActivity(config, (mod) => {
    if (mod.modResults.language !== 'kt') throw new Error('with-nav-bar-theme expects a Kotlin MainActivity');
    mod.modResults.contents = addNavBarTheme(mod.modResults.contents);
    return mod;
  });
};
module.exports.addNavBarTheme = addNavBarTheme;
