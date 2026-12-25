// Settings for phone notifications that live in several files and break
// silently when one of them is changed alone (docs/PUSH_NOTIFICATIONS.md).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

it('the Android channel has the same name in the app, app.json and the server', () => {
  const inApp = /ORDER_CHANNEL_ID = '([^']+)'/.exec(read('customer-app/src/services/notification.service.ts'))?.[1];
  const plugins = JSON.parse(read('customer-app/app.json')).expo.plugins as [string, Record<string, string>][];
  const plugin = plugins.find(([name]) => name === 'expo-notifications')![1];
  expect(inApp).toBeTruthy();
  expect(plugin.defaultChannel).toBe(inApp);
  expect(read('backend/src/utils/customerNotify.ts')).toContain(`channelId: '${inApp}'`);
  expect(fs.existsSync(path.join(root, 'customer-app', plugin.icon))).toBe(true);
});

it('the build upload leaves out what git leaves out — except the Firebase files it needs', () => {
  const rules = (file: string) => read(file).split('\n').filter((line) => line.trim() && !line.startsWith('#'));
  const firebase = ['google-services.json', 'GoogleService-Info.plist'];
  expect(rules('.gitignore')).toEqual(expect.arrayContaining(firebase));
  expect(rules('.easignore')).toEqual(rules('.gitignore').filter((rule) => !firebase.includes(rule)));
});
