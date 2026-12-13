import { RequestHandler } from 'express';
import { randomBytes } from 'node:crypto';
import { config } from '../../config';

function contactField(channel: 'EMAIL' | 'SMS', name: string, label: string, type: string) {
  return `<fieldset data-channel="${channel}">
    <legend>${label} verification</legend>
    <label>${label}<input required type="${type}" name="${name}" autocomplete="${type}"
      ${type === 'tel' ? 'placeholder="+971 50 123 4567"' : ''}></label>
    <button type="button" class="send">Send ${label.toLowerCase()} code</button>
    <div class="challenge" hidden>
      <label>${label} code<input class="code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}"
        autocomplete="one-time-code" aria-describedby="${name}-result"></label>
      <button type="button" class="verify">Verify ${label.toLowerCase()}</button>
    </div>
    <p id="${name}-result" role="status"></p>
    <button type="button" class="change" hidden>Change ${label.toLowerCase()}</button>
  </fieldset>`;
}

// A fragment keeps the bearer credential out of HTTP requests and proxy logs.
export const invitePage: RequestHandler = (_req, res) => {
  const nonce = randomBytes(18).toString('base64');
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
  }).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Prospera invitation</title><style nonce="${nonce}">
body{font:1rem/1.5 system-ui;color:#163329;background:#f6f8f6;margin:0}
main{max-width:26rem;margin:8vh auto;padding:1.5rem}[hidden]{display:none}label{display:block;margin:1rem 0}
input,select,button{box-sizing:border-box;width:100%;padding:.7rem;font:inherit}
button{background:#184d39;color:white;border:0;border-radius:.3rem}
fieldset{margin:1rem 0;padding:1rem;min-width:0;border:1px solid #bacdc6;border-radius:.5rem}
legend{font-weight:600}button{cursor:pointer}button:disabled{opacity:.6;cursor:default}
.change{background:transparent;color:#184d39;text-decoration:underline}
.code{letter-spacing:.35em;font:1.25rem monospace}
:focus-visible{outline:3px solid #287ab7;outline-offset:2px}
</style></head><body><main><p>Prospera</p><h1>Accept your invitation</h1>
<p role="status" id="status">Checking invitation...</p>
<form hidden>
<label id="choice" hidden>Account type
<select name="accountType" required disabled>
<option value="">Choose an account type</option>
<option value="FREELANCER">Independent freelancer</option>
<option value="AGENCY_OWNER">Agency owner</option>
</select></label>
<label>Full name<input required name="fullName" minlength="2" autocomplete="name"></label>
${contactField('EMAIL', 'email', 'Email', 'email')}
${contactField('SMS', 'phone', 'Mobile', 'tel')}
<label>Password<input required type="password" name="password" minlength="8" autocomplete="new-password"></label>
<p>Use at least eight characters, including uppercase, lowercase, a number and a special character.</p>
<button type="submit" disabled>Create account</button></form></main><script nonce="${nonce}">
const api = ${JSON.stringify(config.API_PREFIX).replace(/</g, '\\u003c')};
const form = document.querySelector('form'), statusText = document.querySelector('#status');
const submit = form.querySelector('[type=submit]');
const mobile = form.querySelector('[data-channel=SMS]');
function refresh() {
  mobile.disabled = form.querySelector('[data-channel=EMAIL]').dataset.verified !== 'true';
  submit.disabled = mobile.disabled || mobile.dataset.verified !== 'true';
}
function bindContact(field, state, fixed) {
  const channel = field.dataset.channel;
  const contact = field.querySelector('input');
  const code = field.querySelector('.code');
  const send = field.querySelector('.send');
  const verify = field.querySelector('.verify');
  const change = field.querySelector('.change');
  const challenge = field.querySelector('.challenge');
  const message = field.querySelector('p');
  let retryAt = Date.now() + state.retryAfter * 1000;
  let busy = false;
  let sent = !!state.destination;
  if (sent) contact.value = state.destination;
  function update(verified) {
    field.dataset.verified = String(verified);
    contact.readOnly = fixed || sent || busy;
    send.hidden = verified;
    challenge.hidden = verified || !sent;
    change.hidden = fixed || !sent;
    code.disabled = verified || !sent;
    change.disabled = verify.disabled = busy;
    if (verified) message.textContent = 'Verified';
    refresh();
    countdown();
  }
  function countdown() {
    const seconds = Math.ceil((retryAt - Date.now()) / 1000);
    send.disabled = busy || seconds > 0;
    send.textContent = seconds > 0 ? 'Resend in ' + seconds + 's' :
      (sent ? 'Resend ' : 'Send ') + (channel === 'EMAIL' ? 'email' : 'mobile') + ' code';
  }
  setInterval(countdown, 1000);
  change.onclick = () => {
    sent = false;
    code.value = '';
    contact.value = '';
    message.textContent = 'Verify the new contact before continuing.';
    update(false);
    contact.focus();
  };
  async function request(action) {
    if (busy || !contact.reportValidity()) return;
    if (action === 'verify' && !/^[0-9]{6}$/.test(code.value)) {
      message.textContent = 'Enter all six digits.';
      code.focus();
      return;
    }
    const body = {channel, destination: contact.value};
    if (action === 'verify') body.code = code.value;
    busy = true;
    update(false);
    let verified = false;
    try {
      const response = await fetch(api + '/auth/register/otp/' + action, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error.message);
      if (action === 'send') {
        sent = true;
        retryAt = Date.now() + result.data.retryAfter * 1000;
        message.textContent = 'Enter the six-digit code.';
      } else verified = true;
      code.value = '';
    } catch (error) { message.textContent = error.message; }
    finally {
      busy = false;
      update(verified);
      if (sent && !verified) code.focus();
    }
  }
  send.onclick = () => request('send');
  verify.onclick = () => request('verify');
  code.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); verify.click(); }
  };
  update(state.verified);
}
async function openInvite() {
  const token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (token) {
    const exchange = await fetch(api + '/invitations/exchange', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token})});
    if (!exchange.ok) throw Error('This invitation is unavailable. Request a new invitation from your administrator.');
  }
  const context = await fetch(api + '/auth/register/context');
  if (!context.ok) throw Error('Open your private invitation link to continue.');
  const {email, purpose, verification} = await context.json();
  const chooseType = purpose === 'PARTNER_CHOICE';
  document.querySelector('#choice').hidden = !chooseType;
  form.elements.accountType.disabled = !chooseType;
  form.elements.email.readOnly = !chooseType;
  form.elements.email.value = email || '';
  for (const field of form.querySelectorAll('fieldset')) {
    bindContact(field, verification[field.dataset.channel], field.dataset.channel === 'EMAIL' && !chooseType);
  }
  statusText.textContent = chooseType
    ? 'Choose your account type and enter your details.'
    : 'Create your account using the invited email address.';
  form.hidden = false;
}
openInvite().catch(e => statusText.textContent = e.message);
form.onsubmit = async e => {
  e.preventDefault();
  const button = submit;
  if (submit.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(api + '/auth/register', {method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    const result = await response.json();
    if (!response.ok) throw Error(result.error.message);
    form.reset(); form.hidden = true;
    statusText.textContent = 'Account created. Your application is awaiting approval.';
  } catch (err) {statusText.textContent = err.message;}
  finally {button.disabled = false;}
};
</script></body></html>`);
};
