// Exchange the website password for a scoped ticket. Never forward an ERP cookie.
export async function adminLogin(request, username, password) {
  const response = await request('https://ai.513sjbz.com/api/web-auth/design-login', {
    method:'POST', credentials:'omit', redirect:'error', cache:'no-store',
    headers:{'Content-Type':'application/json',Accept:'application/json'},
    body:JSON.stringify({username,password}), signal:AbortSignal.timeout(15000)
  });
  const result = await response.json().catch(()=>null);
  const ticket = result?.data?.ticket;
  if (!response.ok || result?.code !== 0 || typeof ticket !== 'string' || !ticket) {
    if ([400,401,403].includes(response.status)) throw Error(result?.msg || '请使用北极星网站管理员账号登录');
    throw Error('网站验证暂时不可用，请稍后重试');
  }
  return {ticket};
}
