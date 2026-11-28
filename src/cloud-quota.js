export function isCloudQuotaError(error){return /Exceeded allowed rows (?:read|written) in Durable Objects free tier/i.test(String(error?.message||error));}
export function cloudQuotaResponse(version,now=Date.now()){
 const next=new Date(now);next.setUTCHours(24,0,0,0);
 return Response.json({ok:false,version,code:'CLOUD_STORAGE_QUOTA',error:'Cloudflare免费数据库额度受限，云端暂不可用。额度通常于北京时间08:00重置，实际恢复以服务状态为准；现有数据和输入会保留，请稍后重试，勿重复提交。',retryAt:next.toISOString(),retryAfter:60,readOnly:true},{status:503,headers:{'Cache-Control':'no-store','Retry-After':'60'}});
}
