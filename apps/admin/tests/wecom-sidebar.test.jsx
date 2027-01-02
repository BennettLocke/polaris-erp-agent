// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import * as ww from '@wecom/jssdk';

vi.mock('@wecom/jssdk', () => ({
  env: { isWeCom: true },
  register: vi.fn(),
  ensureConfigReady: vi.fn(),
  getCurExternalChat: vi.fn(),
  getCurExternalContact: vi.fn(),
  sendChatMessage: vi.fn(),
}));

const sign = {
  corpId: 'corp', agentId: '1000032',
  corp: { timestamp: 1, nonceStr: 'a', signature: 'corp-sign' },
  agent: { timestamp: 1, nonceStr: 'b', signature: 'agent-sign' },
};
const requests = [];
const send = () => document.querySelector('article button');
const status = () => document.querySelector('[role=status]').textContent;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  ww.env.isWeCom = true;
  ww.getCurExternalChat.mockResolvedValue({ chatId: 'group' });
  ww.getCurExternalContact.mockResolvedValue({ userId: 'contact' });
  document.body.innerHTML = '<div id="root"></div>';
  history.replaceState(null, '', '/wecom-sidebar/?q=%2F#skip');
  requests.length = 0;
  vi.stubGlobal('fetch', async (url, options) => {
    const path = url.split('/').pop().split('?')[0];
    const data = {
      bootstrap: { appId: 'mini', designs: true, csrf: 'csrf' },
      sign,
      designs: { items: [{ ref: 'one', updated: '2027-01-02T09:41:11' }] },
      'design-shares': { coverUrl: 'https://example.org/cover', token: 'share' },
      suggestion: {},
    }[path];
    if (options.body) requests.push([path, JSON.parse(options.body)]);
    return { ok: true, json: async () => ({ data }) };
  });
});

test('waits for agent authorization before enabling a formatted design card', async () => {
  let ready;
  ww.ensureConfigReady.mockReturnValue(new Promise(resolve => { ready = resolve; }));
  ww.sendChatMessage.mockRejectedValue({ errCode: 42, errMsg: 'sendChatMessage:fail no permission token=private' });
  await import('../wecom-sidebar.jsx');
  await vi.waitFor(() => expect(send()?.disabled).toBe(true));
  expect(document.querySelector('small').textContent).toBe('2027-01-02 09:41');
  const options = ww.register.mock.calls[0][0];
  expect(options).toMatchObject({
    corpId: sign.corpId, agentId: sign.agentId,
    jsApiList: ['getContext', 'getCurExternalChat', 'getCurExternalContact', 'sendChatMessage'],
  });
  expect(await options.getConfigSignature(location.href)).toEqual(sign.corp);
  expect(await options.getAgentConfigSignature(location.href)).toEqual(sign.agent);
  expect(requests).toEqual([['sign', { url: location.href.split('#')[0], retry: false }]]);
  ready();
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  expect(requests).toContainEqual(['suggestion', { chatId: 'group' }]);
  send().click();
  await vi.waitFor(() => expect(status()).toBe('42 sendChatMessage:fail no permission'));
  expect(ww.sendChatMessage).toHaveBeenCalledWith({
    msgtype: 'miniprogram',
    miniprogram: { appid: 'mini', title: '设计稿确认', imgUrl: 'https://example.org/cover',
      page: 'pages/design/preview.html?s=share' },
  });
});

test('refreshes once, reports failure safely and permits manual reauthorization', async () => {
  const error = { errCode: 40093, errMsg: 'agentConfig:fail invalid signature ticket=private' };
  ww.ensureConfigReady.mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValue({});
  ww.getCurExternalChat.mockRejectedValue(new Error('not group'));
  await import('../wecom-sidebar.jsx');
  await vi.waitFor(() => expect(send()?.disabled).toBe(true));
  expect(status()).toBe('40093 agentConfig:fail invalid signature');
  expect(requests.map(([, body]) => body.retry)).toEqual([false, true]);
  ww.register.mock.calls[1][0].onAgentConfigFail(error);
  function dispatchRejection(reason) {
    const event = new Event('unhandledrejection', { cancelable: true });
    window.dispatchEvent(Object.assign(event, { reason }));
    return event.defaultPrevented;
  }
  expect(dispatchRejection(error)).toBe(true);
  expect(dispatchRejection(new Error('unrelated'))).toBe(false);
  document.querySelector('.retry').click();
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  expect(ww.register).toHaveBeenCalledTimes(3);
  expect(requests[2][1].retry).toBe(true);
  expect(requests).toContainEqual(['suggestion', { externalUserId: 'contact' }]);
  expect(document.querySelector('.retry')).toBeNull();
});

test('explains unavailable environment without signing', async () => {
  ww.env.isWeCom = false;
  await import('../wecom-sidebar.jsx');
  await vi.waitFor(() => expect(status()).toContain('未检测到企业微信环境'));
  expect(ww.register).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
});
