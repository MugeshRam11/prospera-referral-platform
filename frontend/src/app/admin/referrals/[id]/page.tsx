'use client';
import {useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import {ApiClient} from '@/lib/api';
import type {AdminCoordinatorItem, LeadItem} from '@/types';

export default function ReferralDetails({params}:{params:{id:string}}){
  const [lead,setLead]=useState<LeadItem|null>(null);
  const [team,setTeam]=useState<AdminCoordinatorItem[]>([]);
  const [selected,setSelected]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const load=useCallback(async()=>{
    const record=await ApiClient.getReferralById(params.id);
    if(!record) throw Error('Referral unavailable');
    setLead(record);setSelected(record.coordinatorId||'');
  },[params.id]);
  useEffect(()=>{load().catch(e=>setError(e.message));},[load]);
  useEffect(()=>{async function roster(){
    const rows:AdminCoordinatorItem[]=[];
    for(let page=1;;page++){
      const result=await ApiClient.getAdminCoordinators({page,limit:100});
      rows.push(...result.coordinators.filter(c=>c.accountStatus==='ACTIVE'));
      if(page>=result.pagination.totalPages)break;
    }
    setTeam(rows);
  } roster().catch(e=>setError(e.message));},[]);
  async function assign(){
    if(!lead || lead.revision==null)return;
    setBusy(true);setError('');
    try{await ApiClient.assignReferral(lead.id,{coordinatorId:selected,expectedRevision:lead.revision,assignmentNote:'Administrator assigned coordinator'});await load();}
    catch(e){setError((e as Error).message);await load();}
    finally{setBusy(false);}
  }
  return <section className="business-workspace"><Link href="/admin/referrals">Referral pipeline</Link>
    {error && <p role="alert">{error}</p>}{lead && <><header><h1>{lead.referenceNo}</h1><p>{lead.service?.name} · {lead.status}</p></header>
    <article><h2>Client and originator</h2><p>{lead.clientName} · {lead.clientPhone} · {lead.clientEmail}</p><p>Submitted by {lead.partner?.fullName} · {new Date(lead.createdAt).toLocaleString()}</p><p>Agency approval · {lead.agencyReviewStage || 'Direct referral'}</p></article>
    <article><h2>Submitted requirements</h2><p>{lead.requirements}</p><p>{lead.notes}</p><dl>{Object.entries(lead.structuredData||{}).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{typeof v==='object'?JSON.stringify(v):String(v)}</dd></div>)}</dl>{lead.packageId && <p>Package · {lead.packageId}</p>}{lead.propertyListingId && <p>Property · {lead.propertyListingId}</p>}</article>
    <article><h2>Assignment and progress</h2><p>Coordinator · {lead.coordinator?.fullName || 'Unassigned'}</p><p>Operational agent · {lead.agent?.fullName || 'Unassigned'}</p>
    {!['DRAFT','WON','LOST','CANCELLED'].includes(lead.status) && <><label>Eligible coordinator<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Select coordinator</option>{team.map(c=><option key={c.id} value={c.id}>{c.fullName}</option>)}</select></label><button disabled={busy||!selected||selected===lead.coordinatorId} onClick={assign}>Confirm assignment</button></>}
    <p>CRM · {lead.crmStage||lead.crmSyncStatus||'Awaiting synchronization'} {lead.crmLeadId}</p></article>
    <article><h2>Consent and commercial terms</h2><p>Client consent · {lead.consentAt?new Date(lead.consentAt).toLocaleString():'No consent recorded'}</p><p>Confirmed value · {lead.actualDealValue==null?'Unavailable':lead.currency+' '+lead.actualDealValue}</p><Link href={'/quotations?ref='+lead.id}>Quotation history</Link></article></>}</section>;
}
