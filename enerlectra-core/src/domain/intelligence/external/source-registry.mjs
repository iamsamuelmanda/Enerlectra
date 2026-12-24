// Candidate URLs are discovery leads, not verified endpoints or permission grants.
export const sourceCandidates = Object.freeze([
 ['moe','Ministry of Energy','https://www.moe.gov.zm/','policy'],
 ['erb','Energy Regulation Board','https://www.erb.org.zm/','regulation'],
 ['zesco','ZESCO','https://www.zesco.co.zm/','utility'],
 ['rea','Rural Electrification Authority','https://www.rea.org.zm/','access'],
 ['financial-insight','Financial Insight','https://financialinsight.africa/','finance']
].map(([id,organization,url,category])=>Object.freeze({id,organization,url,category,method:'https',enabled:false,accessReviewed:false,allowedHosts:Object.freeze([new URL(url).hostname]),cadenceMinutes:360})));
