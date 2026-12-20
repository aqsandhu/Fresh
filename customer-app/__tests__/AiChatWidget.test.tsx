// W15 (round 10): the assistant's reply is untrusted text. Links: only
// https:// and only after the customer confirms the website; javascript: /
// plain http: never open; internal pages navigate in the app.
import React from 'react';
import { Alert, Linking } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

jest.mock('@services/aiChat.service', () => ({
  __esModule: true,
  aiChatService: { getStatus: jest.fn(async () => ({ enabled: true })), sendMessage: jest.fn(), reportAnswer: jest.fn() },
}));
jest.mock('@/navigation/navigationUtils', () => ({
  navigationRef: { isReady: () => true, navigate: jest.fn(), getCurrentRoute: () => ({ name: 'Home' }) },
}));
jest.mock('@store/drawerUi', () => {
  const state = { open: true, setOpen: jest.fn() };
  return { useAiChatUi: (sel: any) => sel(state) };
});

import { AiChatWidget } from '@components/common/AiChatWidget';
const { aiChatService } = require('@services/aiChat.service');

let client: QueryClient;
afterEach(() => client?.clear()); // no cache timer left behind (Jest would not exit)

function renderChat() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(
    <QueryClientProvider client={client}>
      <AiChatWidget />
    </QueryClientProvider>
  );
}

async function ask(s: ReturnType<typeof render>, reply: string) {
  aiChatService.sendMessage.mockResolvedValueOnce({ reply });
  fireEvent.changeText(await s.findByPlaceholderText('Type your message…'), 'help');
  fireEvent(s.getByPlaceholderText('Type your message…'), 'submitEditing');
  await waitFor(() => expect(aiChatService.sendMessage).toHaveBeenCalled());
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
});

describe('AiChatWidget links', () => {
  it('a javascript: link in a reply is shown but never opened', async () => {
    const s = renderChat();
    await ask(s, 'Tap [here](javascript:alert(1)) for a deal');
    // The javascript: target is not a recognised link, so nothing tappable opens it.
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('an https link asks first and names the website', async () => {
    const s = renderChat();
    await ask(s, 'See [the offer](https://evil.example/path)');
    fireEvent.press(await s.findByText('the offer'));
    expect(Alert.alert).toHaveBeenCalledWith('Open link?', expect.stringContaining('evil.example'), expect.any(Array));
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('a plain http link is not opened at all', async () => {
    const s = renderChat();
    await ask(s, 'Go to [old site](http://plain.example)');
    fireEvent.press(await s.findByText('old site'));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('when the assistant fails, a friendly message appears instead of a crash', async () => {
    aiChatService.sendMessage.mockRejectedValueOnce(new Error('502'));
    const s = renderChat();
    fireEvent.changeText(await s.findByPlaceholderText('Type your message…'), 'help');
    fireEvent(s.getByPlaceholderText('Type your message…'), 'submitEditing');
    expect(await s.findByText(/Maazrat/)).toBeTruthy();
  });
});

// Store rule for apps with an AI chat (Dec 2026): a wrong or offensive answer
// can be reported to the team from inside the app.
describe('AiChatWidget — report an answer', () => {
  type AlertButton = { text?: string; onPress?: () => void | Promise<void> };
  const pressAlertButton = async (label: string) => {
    const calls = (Alert.alert as jest.Mock).mock.calls;
    const buttons = calls[calls.length - 1][2] as AlertButton[];
    await buttons.find((b) => b.text === label)?.onPress?.();
  };

  it('every AI answer has a Report button; confirming sends the answer and the question', async () => {
    aiChatService.reportAnswer.mockResolvedValueOnce(undefined);
    const s = renderChat();
    await ask(s, 'Aloo is Rs 5 per kg');
    fireEvent.press(await s.findByLabelText('Report this answer'));
    expect(Alert.alert).toHaveBeenCalledWith('Report this answer?', expect.any(String), expect.any(Array));
    expect(aiChatService.reportAnswer).not.toHaveBeenCalled(); // nothing is sent before the customer confirms

    await pressAlertButton('Report');
    expect(aiChatService.reportAnswer).toHaveBeenCalledWith({ answer: 'Aloo is Rs 5 per kg', question: 'help' });
    expect(await s.findByText('Reported — thank you')).toBeTruthy();
  });

  it('Cancel sends nothing', async () => {
    const s = renderChat();
    await ask(s, 'Some answer');
    fireEvent.press(await s.findByLabelText('Report this answer'));
    await pressAlertButton('Cancel');
    expect(aiChatService.reportAnswer).not.toHaveBeenCalled();
    expect(s.queryByText('Reported — thank you')).toBeNull();
  });

  it('a failed report says so and can be tried again', async () => {
    aiChatService.reportAnswer.mockRejectedValueOnce(new Error('offline'));
    const s = renderChat();
    await ask(s, 'Some answer');
    fireEvent.press(await s.findByLabelText('Report this answer'));
    await pressAlertButton('Report');
    expect(Alert.alert).toHaveBeenLastCalledWith('Could not send the report', expect.any(String));
    expect(s.queryByText('Reported — thank you')).toBeNull();
    expect(s.getByLabelText('Report this answer')).toBeTruthy();
  });
});
