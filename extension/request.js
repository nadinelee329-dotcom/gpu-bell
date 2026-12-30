// Runs in the isolated world of the market tab. Keep the session token here.
async function marketRequest({endpoint, body, account, inspect = false}) {
  const allowed = ['autodl/region/tag', 'user/machine/list', 'order/price/preview'];
  if (!inspect && !allowed.includes(endpoint)) throw Error('只读监控禁止此请求');
  if (location.origin !== 'https://www.autodl.com' ||
      !['/market/list', '/market/list/'].includes(location.pathname)) return {code:'WrongPage'};

  function currentUser() {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const identity = user?.uuid || user?.id;
    if (!identity || !['string', 'number'].includes(typeof identity) || !String(identity).trim()) return null;
    // A subaccount can share the parent ID. Never identify a user by their display name.
    const key = JSON.stringify([String(identity), String(user.sub_name || '')]);
    return {key, user};
  }
  function maskedName(user) {
    const name = user.sub_name || user.nickname || user.nick_name || user.name;
    if (typeof name !== 'string') return '';
    const chars = Array.from(name.replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ''));
    if (chars.length < 2) return '';
    return chars[0] + '•••' + (chars.length > 2 ? chars.at(-1) : '');
  }

  let step = 'Login';
  try {
    const current = currentUser();
    const token = localStorage.getItem('token');
    if (!current || !token) return {code:'NotLoggedIn'};
    if (document.querySelector('[id*=captcha i]:not(script), iframe[src*=captcha i]')?.getBoundingClientRect().height > 0)
      return {code:'Captcha'};

    // The confirmation screen uses local data only. No implicit first-request binding.
    if (inspect) {
      // Only read GPU-like checkbox captions with a marketplace availability counter.
      const models = new Set();
      for (const item of document.querySelectorAll('label, [role="checkbox"], .el-checkbox__label')) {
        const name = item.innerText?.replace(/\s+/g,' ').trim()
          .match(/^(.{2,64}?)\s*[（(]\s*\d+\s*\/\s*\d+\s*[）)]$/u)?.[1]?.trim();
        if (name && /\d/.test(name) && /[A-Za-z]/.test(name)) models.add(name);
      }
      return {code:'Success', account:current.key, label:maskedName(current.user), models:[...models]};
    }
    if (!account || current.key !== account) return {code:'AccountChanged'};

    step = 'Network';
    const isRegion = endpoint === 'autodl/region/tag';
    const prefix = current.user.sub_name ? '/api/v1/sub_user/' : '/api/v1/';
    const opts = {redirect:'error', signal:AbortSignal.timeout(15000)};
    const response = isRegion
      ? await fetch('https://fe-config-backend.autodl.com/api/v1/autodl/region/tag', {
          ...opts, credentials:'omit'
        })
      : await fetch('https://www.autodl.com' + prefix + endpoint, {
          ...opts, method:body === null ? 'GET' : 'POST',
          headers:{Authorization:token, 'Content-Type':'application/json',
            AppVersion:JSON.parse(localStorage.getItem('app_version') || '{}').version || '0.0.0'},
          body:body === null ? undefined : JSON.stringify(body)
        });
    if (response.ok === false) return {code:'HTTP' + response.status};
    step = 'Response';
    const result = await response.json();
    // Ignore even a successful response if the user changed during the request.
    if (currentUser()?.key !== account || localStorage.getItem('token') !== token)
      return {code:'AccountChanged'};
    step = 'Format';
    if (result.code !== 'Success' && !(isRegion && result.code === 'OK'))
      return {code:String(result.code || 'NoCode').slice(0,40)};
    let data = result.data;
    if (endpoint === 'order/price/preview') data = {origin_price:data?.origin_price};
    if (endpoint === 'user/machine/list') {
      const fields = ['gpu_name','machine_id','region_sign','gpu_idle_num','on_line','max_instance_num',
                      'binding_instance_num','rent_mode','cpu_per_gpu','cpu_num','cpu_name'];
      data = {result_total:data?.result_total, list:Array.isArray(data?.list) ? data.list.map(h => ({
        ...Object.fromEntries(fields.map(k => [k,h[k]])), cpu_name:h.machine_base_info?.cpu_name || h.cpu_name
      })) : null};
    }
    return {code:'Success', data};
  } catch (error) {
    return {code:step + '-' + error.name};
  }
}
