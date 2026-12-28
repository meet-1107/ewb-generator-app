const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The web app keeps its data in IndexedDB (lib/web-storage.ts); on phones AsyncStorage is unchanged.
const resolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) => {
  if (platform === 'web' && name === '@react-native-async-storage/async-storage') return { type: 'sourceFile', filePath: path.join(__dirname, 'lib', 'web-storage.ts') };
  return (resolve ?? context.resolveRequest)(context, name, platform);
};

module.exports = config;
