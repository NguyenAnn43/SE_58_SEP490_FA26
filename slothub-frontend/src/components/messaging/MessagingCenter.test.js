import { act, fireEvent, render, screen } from '@testing-library/react';
import MessagingCenter from './MessagingCenter';
import { AuthContext } from '../../context/AuthContext';
import api from '../../api/axios';

jest.mock('../../api/axios', () => ({
  __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn() },
}));
const mockEvents = {};
jest.mock('../../utils/socket', () => ({
  connectUserSocket: () => ({
    on: (name, fn) => { mockEvents[name] = fn; }, off: jest.fn(),
    io: { on: jest.fn(), off: jest.fn() },
  }),
  joinConversation: jest.fn(),
}));

const conversations = ['A', 'B'].map(id => ({ _id: id, title: id, type: 'VENDOR_ADMIN' }));
const list = { data: { conversations } };
const history = (index, body) => ({ data: {
  conversation: conversations[index], messages: [{ _id: body, sender: 'other', body }],
} });

describe.each(['vendor', 'admin'])('%s chat', mode => {
  beforeEach(() => {
    api.get.mockResolvedValue(list);
    api.put.mockResolvedValue({});
    render(<AuthContext.Provider value={{ user: { _id: 'me', role: mode } }}>
      <MessagingCenter mode={mode} />
    </AuthContext.Provider>);
  });

  test('late history cannot overwrite the selected chat or mark the old chat read', async () => {
    let finish;
    api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(history(1, 'second'));
    fireEvent.click(await screen.findByText('A'));
    fireEvent.click(screen.getByText('B'));
    await screen.findByText('second');
    await act(async () => finish(history(0, 'first')));
    expect(screen.queryByText('first')).toBeNull();
    expect(api.put).not.toHaveBeenCalledWith('/messages/conversations/A/read');
    expect(api.put).toHaveBeenCalledWith('/messages/conversations/B/read');
  });

  test('keeps drafts and delayed sends out of the next chat; receives live replies once', async () => {
    let finish;
    api.get.mockResolvedValueOnce(history(0, 'first'));
    fireEvent.click(await screen.findByText('A'));
    await screen.findByText('first');
    const input = screen.getByRole('textbox');
    api.post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.change(input, { target: { value: 'sent' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.post).toHaveBeenCalledWith('/messages/conversations/A/messages', { body: 'sent' });
    fireEvent.change(input, { target: { value: 'draft' } });
    api.get.mockResolvedValueOnce(history(1, 'second'));
    fireEvent.click(screen.getByText('B'));
    await screen.findByText('second');
    expect(screen.getByRole('textbox')).toHaveValue('');
    await act(async () => finish({ data: { message: { _id: '1', sender: 'me', body: 'sent' } } }));
    expect(screen.queryByText('sent')).toBeNull();
    const event = { conversationId: 'B', message: { _id: '2', sender: 'other', body: 'reply' } };
    await act(async () => {
      mockEvents.new_message(event);
      mockEvents.new_message(event);
    });
    expect(screen.getAllByText('reply')).toHaveLength(1);
  });
});
