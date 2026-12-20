import apiClient from './api';
import { withCityParams } from '@/lib/apiHelpers';

export type ChatRole = 'user' | 'assistant';
export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export const aiChatService = {
  async getStatus(): Promise<{ enabled: boolean }> {
    try {
      const res = await apiClient.get('/ai-chat/status');
      return res.data?.data || res.data || { enabled: false };
    } catch {
      return { enabled: false };
    }
  },

  async sendMessage(messages: ChatMessage[], page?: string): Promise<{ reply: string }> {
    const res = await apiClient.post(
      '/ai-chat/message',
      { messages, page },
      { params: withCityParams() }
    );
    return res.data?.data || res.data;
  },

  /** Flag an answer as wrong or inappropriate (reviewed by the Fresh Bazar team). */
  async reportAnswer(report: { answer: string; question?: string; reason?: string }): Promise<void> {
    await apiClient.post('/ai-chat/report', { ...report, platform: 'customer-app' });
  },
};

export default aiChatService;
