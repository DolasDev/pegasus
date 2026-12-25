// Setup file for jest tests
// Built-in matchers are now included in @testing-library/react-native v12.4+

// Provide EXPO_PUBLIC_COGNITO_* env vars so getMobileConfig() works in tests
// that import modules calling it at module scope (e.g. _layout.tsx).
process.env.EXPO_PUBLIC_API_URL = 'http://localhost:3000'
process.env.EXPO_PUBLIC_COGNITO_REGION = 'us-east-1'
process.env.EXPO_PUBLIC_COGNITO_USER_POOL_ID = 'us-east-1_TestPool123'
process.env.EXPO_PUBLIC_COGNITO_CLIENT_ID = 'test-mobile-client-id'
process.env.EXPO_PUBLIC_COGNITO_DOMAIN = 'https://pegasus-test.auth.us-east-1.amazoncognito.com'
process.env.EXPO_PUBLIC_COGNITO_REDIRECT_URI = 'movingapp://auth/callback'

// RNTL's waitFor/findBy give up after 1s by default — the async twin of Jest's 5s testTimeout,
// and starved by the same CI load (see testTimeout in jest.config.js). On 2026-10-30
// labor-crew.test.tsx "saves a new rating and comment" took 156s for the file in CI and its
// waitFor for a resolved mock's re-render ran out of its 1s. A real failure still fails, just
// later; this only stops a slow runner from reading as a broken screen.
require('@testing-library/react-native').configure({ asyncUtilTimeout: 10000 })

// Global cleanup after each test
afterEach(() => {
  jest.clearAllMocks();
});

// Global cleanup after all tests
afterAll(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

// Mock AsyncStorage
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(() => Promise.resolve(null)),
    setItem: jest.fn(() => Promise.resolve()),
    removeItem: jest.fn(() => Promise.resolve()),
    clear: jest.fn(() => Promise.resolve()),
  },
}));

// Mock expo-secure-store
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

// Mock expo-notifications (native module; not transformed by jest). Defaults to
// permission granted + a stub token so push code paths are exercisable.
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(() => Promise.resolve()),
  getPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: 'ExponentPushToken[test]' })),
  getNotificationChannelAsync: jest.fn(() => Promise.resolve(null)),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { NONE: 2, DEFAULT: 5 },
}));

// Mock expo-device — default to non-physical so registerForPush() no-ops in
// tests (a physical device is required for real push tokens).
jest.mock('expo-device', () => ({ isDevice: false }));

// Mock expo-constants
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: {
        EXPO_PUBLIC_ENV: 'test',
      },
      version: '1.0.0',
    },
  },
}));

// Mock expo-router
jest.mock('expo-router', () => {
  const React = require('react');
  const StackMock = jest.fn(({ children }) => React.createElement(React.Fragment, null, children));
  StackMock.Screen = jest.fn(() => null);
  StackMock.Protected = jest.fn(({ children }) => React.createElement(React.Fragment, null, children));
  return {
    useRouter: jest.fn(() => ({
      push: jest.fn(),
      replace: jest.fn(),
      back: jest.fn(),
    })),
    useLocalSearchParams: jest.fn(() => ({})),
    // Tests have no navigator, so "focus" is simply mount (and a changed callback).
    useFocusEffect: jest.fn((effect) => React.useEffect(() => effect(), [effect])),
    useSegments: jest.fn(() => []),
    Stack: StackMock,
    Tabs: jest.fn(({ children }) => React.createElement(React.Fragment, null, children)),
    Link: jest.fn(({ children }) => React.createElement(React.Fragment, null, children)),
    SplashScreen: {
      preventAutoHideAsync: jest.fn(() => Promise.resolve()),
      hideAsync: jest.fn(() => Promise.resolve()),
    },
  };
});

// Mock expo-web-browser
jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(() => Promise.resolve({ type: 'cancel' })),
  dismissBrowser: jest.fn(),
}));

// Mock expo-crypto
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn((size) => Promise.resolve(new Uint8Array(size).fill(65))),
  digestStringAsync: jest.fn(() => Promise.resolve('bW9jay1kaWdlc3Q')),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  // A distinct v4-shaped id per call, like the real one.
  randomUUID: jest.fn(() => {
    globalThis.__mockUuidSeq = (globalThis.__mockUuidSeq ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(globalThis.__mockUuidSeq).padStart(12, '0')}`;
  }),
}));

// Mock expo-image-picker
jest.mock('expo-image-picker', () => ({
  getCameraPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'granted', granted: true, canAskAgain: true })
  ),
  requestCameraPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'granted' })
  ),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
  launchCameraAsync: jest.fn(() =>
    Promise.resolve({
      canceled: false,
      assets: [{ uri: 'mock://photo.jpg' }],
    })
  ),
}));

// Mock expo-document-picker (native module): cancelled unless a test says otherwise.
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
}));

// Mock expo-file-system (native module) with a file system in memory: `__files`
// maps a URI to its base64 content. Tests that need other behavior mock it themselves.
jest.mock('expo-file-system/legacy', () => {
  const files = new Map();
  const under = (dir) => [...files.keys()].filter((k) => k.startsWith(dir));
  return {
    __files: files,
    documentDirectory: 'file:///docs/',
    cacheDirectory: 'file:///cache/',
    EncodingType: { Base64: 'base64', UTF8: 'utf8' },
    FileSystemUploadType: { BINARY_CONTENT: 0 },
    makeDirectoryAsync: jest.fn(() => Promise.resolve()),
    getInfoAsync: jest.fn(async (uri) => {
      if (files.has(uri)) {
        const size = Buffer.from(files.get(uri), 'base64').length;
        return { exists: true, isDirectory: false, size, uri };
      }
      return { exists: under(uri).length > 0, isDirectory: true, uri };
    }),
    readAsStringAsync: jest.fn(async (uri, opts = {}) => {
      const bytes = Buffer.from(files.get(uri) ?? '', 'base64');
      const from = opts.position ?? 0;
      return bytes.subarray(from, opts.length ? from + opts.length : undefined).toString('base64');
    }),
    writeAsStringAsync: jest.fn(() => Promise.resolve()),
    copyAsync: jest.fn(async ({ from, to }) => {
      if (!files.has(from)) throw new Error(`No such file: ${from}`);
      files.set(to, files.get(from));
    }),
    deleteAsync: jest.fn(async (uri) => {
      for (const k of under(uri)) files.delete(k);
    }),
    readDirectoryAsync: jest.fn(async (dir) => [
      ...new Set(under(dir).map((k) => k.slice(dir.length).split('/')[0])),
    ]),
    uploadAsync: jest.fn(() => Promise.resolve({ status: 200, body: '' })),
  };
});

// The newer API over the same files: only what src/chat/photoLocation uses.
jest.mock('expo-file-system', () => {
  const { __files: files } = require('expo-file-system/legacy');
  class File {
    constructor(uri) {
      this.uri = uri;
    }
    get size() {
      return Buffer.from(files.get(this.uri) ?? '', 'base64').length;
    }
    open() {
      if (!files.has(this.uri)) throw new Error(`No such file: ${this.uri}`);
      const bytes = Buffer.from(files.get(this.uri), 'base64');
      return {
        offset: 0,
        readBytes(length) {
          const read = Uint8Array.from(bytes.subarray(this.offset, this.offset + length));
          this.offset += read.length;
          return read;
        },
        writeBytes(data) {
          bytes.set(data, this.offset);
          this.offset += data.length;
        },
        close: () => files.set(this.uri, bytes.toString('base64')),
      };
    }
  }
  return { File };
});

// Mock expo-contacts (native module). Defaults to full access and an empty
// address book; the Labor import tests override per case.
jest.mock('expo-contacts', () => ({
  getPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'granted', granted: true, canAskAgain: true, accessPrivileges: 'all' })
  ),
  requestPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'granted', granted: true, canAskAgain: true, accessPrivileges: 'all' })
  ),
  getContactsAsync: jest.fn(() => Promise.resolve({ data: [], hasNextPage: false, hasPreviousPage: false })),
  presentAccessPickerAsync: jest.fn(() => Promise.resolve([])),
  Fields: { Name: 'name', PhoneNumbers: 'phoneNumbers', Emails: 'emails' },
  SortTypes: { FirstName: 'firstName', LastName: 'lastName' },
}));

// Mock expo-sharing (native module).
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  shareAsync: jest.fn(() => Promise.resolve()),
}));

// Mock react-native-safe-area-context
jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  return {
    SafeAreaProvider: ({ children }) => React.createElement('SafeAreaProvider', null, children),
    SafeAreaView: ({ children, style }) => React.createElement('SafeAreaView', { style }, children),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});

// Mock logger
jest.mock('./src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    transport: { log: jest.fn() },
    logAuth: jest.fn(),
    logOrderStatusChange: jest.fn(),
    logCameraCapture: jest.fn(),
    logOrderLoad: jest.fn(),
    logNavigation: jest.fn(),
  },
}));
