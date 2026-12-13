import { RequestHandler } from 'express';
import { randomBytes } from 'node:crypto';
import { config } from '../../config';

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
<label>Email<input required type="email" name="email" readonly autocomplete="email"></label>
<label>Password<input required type="password" name="password" minlength="8" autocomplete="new-password"></label>
<p>Use at least eight characters, including uppercase, lowercase, a number and a special character.</p>
<button>Create account</button></form></main><script nonce="${nonce}">
const api = ${JSON.stringify(config.API_PREFIX).replace(/</g, '\\u003c')};
const form = document.querySelector('form'), statusText = document.querySelector('#status');
async function openInvite() {
  const token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (token) {
    const exchange = await fetch(api + '/invitations/exchange', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token})});
    if (!exchange.ok) throw Error('This invitation is unavailable. Request a new invitation from your administrator.');
  }
  const context = await fetch(api + '/auth/register/context');
  if (!context.ok) throw Error('Open your private invitation link to continue.');
  const {email, purpose} = await context.json();
  const chooseType = purpose === 'PARTNER_CHOICE';
  document.querySelector('#choice').hidden = !chooseType;
  form.elements.accountType.disabled = !chooseType;
  form.elements.email.readOnly = !chooseType;
  form.elements.email.value = email || '';
  statusText.textContent = chooseType
    ? 'Choose your account type and enter your details.'
    : 'Create your account using the invited email address.';
  form.hidden = false;
}
openInvite().catch(e => statusText.textContent = e.message);
form.onsubmit = async e => {
  e.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const response = await fetch(api + '/auth/register', {method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    const result = await response.json();
    if (!response.ok) throw Error(result.error.message);
    form.reset(); form.hidden = true;
    statusText.textContent = 'Account created. Email verification is required before you can sign in.';
  } catch (err) {statusText.textContent = err.message;}
  finally {button.disabled = false;}
};
</script></body></html>`);
};
