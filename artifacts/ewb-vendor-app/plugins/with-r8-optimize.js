const { withAppBuildGradle, withGradleProperties } = require('expo/config-plugins');

/** Room for the app's saved data, in MB: AsyncStorage stops saving at 6 by default, about 100 product photos. */
const STORAGE_MB = '100';

/**
 * R8 for release builds (Play Console recommendation): the optimising ProGuard defaults
 * instead of the non-optimising ones, and optimised resource shrinking (AGP 8.6+).
 * Minify and resource shrinking themselves are switched on by expo-build-properties.
 * Also sets how much the app may save on the phone (STORAGE_MB).
 */
module.exports = function withR8Optimize(config) {
  config = withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = mod.modResults.contents.replace('getDefaultProguardFile("proguard-android.txt")', 'getDefaultProguardFile("proguard-android-optimize.txt")');
    return mod;
  });
  return withGradleProperties(config, (mod) => {
    const items = mod.modResults;
    if (!items.some((item) => item.type === 'property' && item.key === 'android.r8.optimizedResourceShrinking')) {
      items.push({ type: 'property', key: 'android.r8.optimizedResourceShrinking', value: 'true' });
    }
    if (!items.some((item) => item.type === 'property' && item.key === 'AsyncStorage_db_size_in_MB')) {
      items.push({ type: 'property', key: 'AsyncStorage_db_size_in_MB', value: STORAGE_MB });
    }
    return mod;
  });
};
