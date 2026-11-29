import json,os,time,uuid,mimetypes
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
# Run against a seeded isolated review API. Each execution creates synthetic review data.
out=Path(os.environ['PROSPERA_REVIEW_OUTPUT'])
out.mkdir(parents=True,exist_ok=True)
root=Path(__file__).resolve().parents[2]/'frontend'
build=Path(os.environ['PROSPERA_REVIEW_FRONTEND_BUILD'])
base='http://127.0.0.1:'+str(int(os.environ['PROSPERA_REVIEW_API_PORT']))
api=base+'/api/v1'
accounts=json.loads(Path(os.environ['PROSPERA_REVIEW_ACCOUNTS']).read_text())
tag=uuid.uuid4().hex[:6]
def serve(route):
 path=urlsplit(route.request.url).path
 if path.startswith('/api/'): return route.continue_()
 if path.startswith('/_next/static/'): f=build/path.removeprefix('/_next/')
 elif path.startswith('/_next/image'): return route.fulfill(status=204)
 elif (root/'public'/path.lstrip('/')).is_file(): f=root/'public'/path.lstrip('/')
 else: f=build/'server/app'/((path.strip('/') or 'index')+'.html')
 if f.is_file(): return route.fulfill(body=f.read_bytes(),content_type='text/javascript' if f.suffix=='.js' else mimetypes.guess_type(f.name)[0] or 'application/octet-stream')
 print('Missing compiled asset',path,flush=True); route.fulfill(status=404)
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome')
 pages={}
 def call(role,method,path,data=None,expected=200):
  p=pages[role]
  for attempt in range(4):
   try: token=p.evaluate("localStorage.getItem('prospera_corporate_session_token')");break
   except Exception:
    if attempt==3: raise
    p.wait_for_timeout(400)
  r=p.request.fetch(api+path,method=method,headers={'Authorization':'Bearer '+token},data=data)
  assert r.status==expected,(method,path,expected,r.status,r.text()[:220])
  return r.json().get('data')
 def goto(k,path):
  p=pages[k];p.goto(base+path);return p
 def snap(p,name):
  for width in [1366,375]:
   p.set_viewport_size({'width':width,'height':850})
   p.wait_for_timeout(350)
   assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),(name,width)
   p.screenshot(path=out/f'{name}-{width}.png',full_page=True)
  p.set_viewport_size({'width':1366,'height':850})
 def wait(lead,k,status):
  expect(pages[k].locator('article h2').first).to_have_text(status.replace('_',' '))
 for a in accounts:
  k=a['email'].split('@')[0];ctx=b.new_context(viewport={'width':1366,'height':850})
  ctx.route(base+'/**',serve);p=ctx.new_page();p.set_default_timeout(10000);pages[k]=p
  p.on('pageerror',lambda error: print('Page error',str(error)[:130],flush=True))
  p.on('response',lambda res: print('API error',res.status,urlsplit(res.url).path,flush=True) if '/api/' in res.url and res.status>=400 else None)
  print('Testing',k,flush=True)
  p.goto(base+'/auth/login');p.wait_for_timeout(350);p.locator('#email-input').fill(a['email']);p.locator('#password-input').fill(a['password'])
  p.get_by_role('button',name='Sign In to Portal').click();p.get_by_role('button',name='Open profile menu').wait_for()
  assert call(k,'GET','/auth/me')['user']['email']==a['email']
 print('All seven browser logins passed',flush=True)
 a=goto('admin','/admin/properties')
 a.get_by_text('Import property manually').click()
 for label,val in [('Listing title','QA Waterfront '+tag),('Project','Workflow review'),('Developer','Synthetic developer'),('Location','Dubai'),('Unit type','Office'),('Asking price','125000'),('Availability','Review fixture'),('Inventory reference','qa-'+tag)]:
  a.get_by_label(label,exact=True).fill(val)
 a.locator('select[name=propertyType]').select_option('Commercial');a.get_by_role('button',name='Import for review').click()
 row=a.locator('article').filter(has_text='QA Waterfront '+tag)
 for state in ['PENDING REVIEW','APPROVED','PUBLISHED']:
  assert all(p['title']!='QA Waterfront '+tag for p in call('agent','GET','/properties/published'))
  row.get_by_role('button',name=state,exact=True).click()
 expect(row.locator('strong').last).to_have_text('PUBLISHED');snap(a,'admin-publication')
 prop=next(p for p in call('agent','GET','/properties/published') if p['title']=='QA Waterfront '+tag)
 a=goto('admin','/admin/commission-rules');a.get_by_role('button',name='Create rule').click()
 a.get_by_label('Rule name').fill('Published project '+tag);a.get_by_label('Scope',exact=False).select_option('property')
 a.locator('select[name=scope]').select_option(prop['id']);a.get_by_label('Partner percentage').fill('3.75');a.get_by_label('Agent percentage').fill('2.25');a.get_by_label('Effective from').fill('2026-01-01')
 snap(a,'commission-editor');a.get_by_role('button',name='Save rule').click()
 row=a.locator('.business-row').filter(has_text='Published project '+tag);expect(row).to_be_visible();snap(a,'commission-rules')
 overlap=dict(ruleName='Overlapping QA rule',propertyListingId=prop['id'],validFrom='2026-01-01',currency='AED',partnerCommissionBps=100,agentCommissionBps=100)
 call('admin','POST','/admin/commission-rules',overlap,409)
 call('admin','POST','/admin/commission-rules',{**overlap,'validUntil':'2025-12-31'},400)
 services=call('partner','GET','/referrals/services')
 re=next(s for s in services if s['slug']=='real-estate')
 adv=next(s for s in services if s['slug']=='corporate-advisory')
 def lead(role,svc,**kw):
  return call(role,'POST','/referrals',dict(serviceId=svc['id'],clientName='Synthetic client '+tag,clientPhone='000'+str(time.time_ns())[-12:],expectedDealValue=None,requirements='Corporate structure review',consent=True,**{k:v for k,v in kw.items() if k!='expectedDealValue'}) | {'expectedDealValue':kw.get('expectedDealValue')},201)
 p=goto('agent','/properties');card=p.locator('article').filter(has_text=prop['title']);expect(card).to_be_visible();card.get_by_text('Commission terms').click();snap(p,'published-catalogue')
 assert 'listing='+prop['id'] in card.get_by_text('Refer client').get_attribute('href')
 direct=lead('agent',re,propertyListingId=prop['id'],expectedDealValue=125000);old=call('agent','GET','/quotations/'+direct['id']+'/estimate');assert float(old['amount'])==2812.5
 row.get_by_role('button',name='Edit',exact=True).click();a.get_by_label('Agent percentage').fill('4');a.get_by_role('button',name='Save rule').click();expect(row).to_contain_text('Version 2')
 assert call('agent','GET','/quotations/'+direct['id']+'/estimate')==old
 partner=lead('partner',adv);assert partner['status']=='SUBMITTED'
 l=lead('member',adv);id=l['id'];assert l['agencyReviewStage']=='PENDING_AGENCY_APPROVAL'
 call('coordinator','GET','/quotations/'+id,expected=404)
 call('agency-admin','PATCH','/referrals/'+id+'/agency-review',{'decision':'approve'})
 call('owner','POST','/quotations/'+id,{'version':0,'status':'PRICING_IN_PROGRESS'},403)
 path='/quotations?ref='+id
 c=goto('coordinator',path);c.get_by_label('Review message').fill('Please confirm jurisdiction');c.get_by_role('button',name='Request information').click();wait(id,'coordinator','INFORMATION_REQUIRED')
 c.get_by_role('button',name='Start pricing').click();wait(id,'coordinator','PRICING_IN_PROGRESS')
 c.get_by_role('button',name='Add itemized charge').click();c.get_by_label('Charge description').fill('Advisory review');c.get_by_label('Charge amount').fill('1250.55')
 c.get_by_role('button',name='Submit for approval').click();wait(id,'coordinator','PENDING_APPROVAL');snap(c,'coordinator-quotation')
 assert 'items' not in call('member','GET','/quotations/'+id)[-1]
 call('coordinator','POST','/quotations/'+id,{'version':3,'status':'QUOTED'},403)
 a=goto('admin',path);a.get_by_role('button',name='Approve and release',exact=True).click();wait(id,'admin','QUOTED')
 m=goto('member',path);expect(m.get_by_text('Total Â· AED 1250.55')).to_be_visible();snap(m,'released-quotation')
 call('partner','GET','/quotations/'+id,expected=404);call('member','GET','/admin/commission-rules',expected=403)
 hist=call('member','GET','/quotations/'+id);assert len(hist)==4 and hist[-1]['total']=='1250.55'
 call('coordinator','POST','/quotations/'+id,{'version':4,'status':'REVISED','message':'Additional filing requested'},201)
 call('coordinator','POST','/quotations/'+id,{'version':5,'status':'PENDING_APPROVAL','currency':'AED','items':[{'description':'Revised advisory filing','amount':'1305.10'}]},201)
 call('admin','POST','/quotations/'+id,{'version':6,'status':'QUOTED'},201)
 hist=call('member','GET','/quotations/'+id)
 assert [v['total'] for v in hist if v['status']=='QUOTED']==['1250.55','1305.1']
 (out/'run.json').write_text(json.dumps({'fixture':tag,'quotationReference':l['referenceNo'],'propertyReference':direct['referenceNo'],'historicalEstimate':old,'quoteVersions':[r['status'] for r in hist]},indent=2))
 print('Property publication, frozen rules, direct referrals, agency intake and approved quotation passed.',flush=True)
 b.close()
