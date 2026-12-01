'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {ApiClient} from '@/lib/api';
interface Operations {counts:Record<string,number>;total:number;assigned:number;unassigned:number;inProgress:number;values:{currency:string;value:string}[];pendingQuotes:number;workload:{id:string;fullName:string}[];kyc:number;activity:{id:string;action:string;createdAt:string}[];trend:{day:string;count:number}[]}
export default function Overview(){
 const [data,setData]=useState<Operations|null>(null),[error,setError]=useState('');
 useEffect(()=>{ApiClient.request<Operations>('/admin/operations-overview').then(setData).catch(e=>setError(e.message));},[]);
 if(!data)return <p role="status">{error||'Loading operations…'}</p>;
 const pipeline='/admin/referrals';
 const cards:[string,string|number,string][]=[
 ['Total referrals',data.total,pipeline],['New referrals',data.counts.SUBMITTED||0,pipeline+'?status=SUBMITTED'],
 ['Unassigned referrals',data.unassigned,pipeline+'?assignmentStatus=UNASSIGNED'],['Assigned referrals',data.assigned,pipeline+'?assignmentStatus=ASSIGNED'],
 ['In progress',data.inProgress,pipeline+'?phase=IN_PROGRESS'],['Closed won',data.counts.WON||0,pipeline+'?status=WON'],['Lost',data.counts.LOST||0,pipeline+'?status=LOST'],
 ['Confirmed deal value',data.values.map(v=>v.currency+' '+v.value).join(' · ')||'Unavailable',pipeline+'?status=WON'],['Pending KYC reviews',data.kyc,'/admin/kyc']];
 return <section className="business-workspace"><header><h1>Operations overview</h1></header><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{cards.map(([label,value,href])=><Link className="rounded-xl bg-white p-4 border" key={label} href={href}><span>{label}</span><strong className="block text-2xl">{value}</strong></Link>)}</div>
 <article><h2>Referral stages</h2>{Object.entries(data.counts).map(([stage,count])=><p key={stage}><Link href={pipeline+'?status='+stage}>{stage} · {count}</Link> <meter value={count} min={0} max={data.total||1}/></p>)}</article>
 <article><h2>Referral volume over 30 days</h2>{data.trend.map(d=><p key={d.day}>{d.day} <meter min={0} max={Math.max(...data.trend.map(i=>i.count))} value={d.count}/> {d.count}</p>)}</article>
 <article><h2>Operations queue</h2><p><Link href={pipeline+'?assignmentStatus=UNASSIGNED'}>{data.unassigned} awaiting coordinator assignment</Link></p><p>{data.pendingQuotes} quotations awaiting approval</p><Link href="/admin/coordinators">Coordinator workload</Link></article>
 <article><h2>Verified revenue</h2><p>Unavailable pending an approved revenue definition.</p></article>
 <article><h2>Recent activity</h2>{data.activity.map(a=><p key={a.id}>{new Date(a.createdAt).toLocaleString()} · {a.action}</p>)}</article></section>;
}
