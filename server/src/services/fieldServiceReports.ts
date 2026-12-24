/** Native visit report input. Actor identity and execution state belong to the server. */
export type VisitMaterial={description:string;quantity:number;unit:string;reference:string|null};
export type CustomerAcknowledgement={status:'CONFIRMED'|'DECLINED'|'UNAVAILABLE'|'NOT_APPLICABLE';personName:string|null;note:string|null;reference:string|null};
export type VisitCompletionReportInput={workSummary:string;materialsDisposition:'NONE_USED'|'RECORDED';materials:VisitMaterial[];acknowledgement:CustomerAcknowledgement;evidence:Array<{type:string;reference:string}>;correctionReason:string|null};
type Result={valid:true;report:VisitCompletionReportInput}|{valid:false;code:string;message:string};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function text(value:unknown,max:number,required=false):string|null|undefined{
 if(value===undefined||value===null||value==='')return required?undefined:null;
 if(typeof value!=='string')return undefined;
 const result=value.trim();return result.length<=max&&(result.length>0||!required)?result||null:undefined;
}
const unknownKeys=(value:Record<string,unknown>,keys:readonly string[])=>Object.keys(value).some(key=>!keys.includes(key));
export function validateVisitCompletionReport(value:unknown):Result{
 const fail=(code:string,message:string):Result=>({valid:false,code,message});
 if(!object(value)||unknownKeys(value,['workSummary','materialsDisposition','materials','acknowledgement','evidence','correctionReason']))return fail('VISIT_REPORT_INVALID','Provide the visit outcome, materials, customer response and evidence only.');
 const workSummary=text(value.workSummary,4000,true);
 if(!workSummary||workSummary.length<10)return fail('VISIT_REPORT_SUMMARY_REQUIRED','Describe what was done in 10 to 4,000 characters.');
 if(typeof value.materialsDisposition!=='string'||!['NONE_USED','RECORDED'].includes(value.materialsDisposition)||!Array.isArray(value.materials)||value.materials.length>50)return fail('VISIT_REPORT_MATERIALS_INVALID','Say whether materials were used and record up to 50 items.');
 if(value.materialsDisposition==='NONE_USED'&&value.materials.length!==0||value.materialsDisposition==='RECORDED'&&value.materials.length===0)return fail('VISIT_REPORT_MATERIALS_REQUIRED','Record the materials used, or select that no materials were used.');
 const materials:VisitMaterial[]=[];
 for(const item of value.materials){
  if(!object(item)||unknownKeys(item,['description','quantity','unit','reference']))return fail('VISIT_REPORT_MATERIAL_INVALID','Provide each material description, quantity, unit and optional reference.');
  const description=text(item.description,200,true),unit=text(item.unit,40,true),reference=text(item.reference,300);
  const quantity=item.quantity;
  if(!description||!unit||reference===undefined||typeof quantity!=='number'||!Number.isFinite(quantity)||quantity<=0||quantity>=1e9||Number(quantity.toFixed(3))!==quantity)return fail('VISIT_REPORT_MATERIAL_INVALID','Give each material a description, unit and positive quantity with up to three decimal places.');
  materials.push({description,quantity,unit,reference});
 }
 const a=value.acknowledgement;
 if(!object(a)||unknownKeys(a,['status','personName','note','reference'])||typeof a.status!=='string'||!['CONFIRMED','DECLINED','UNAVAILABLE','NOT_APPLICABLE'].includes(a.status))return fail('VISIT_REPORT_ACKNOWLEDGEMENT_INVALID','Record whether the customer confirmed the work, declined, was unavailable or did not need to confirm.');
 const personName=text(a.personName,160),note=text(a.note,2000),reference=text(a.reference,300);
 if(personName===undefined||note===undefined||reference===undefined)return fail('VISIT_REPORT_ACKNOWLEDGEMENT_INVALID','Check the customer response details.');
 if(a.status==='CONFIRMED'&&(!personName||!reference))return fail('VISIT_REPORT_CONFIRMATION_EVIDENCE_REQUIRED','Record who confirmed the work and a confirmation reference.');
 if(a.status!=='CONFIRMED'&&!note)return fail('VISIT_REPORT_RESPONSE_NOTE_REQUIRED','Explain why customer confirmation was declined, unavailable or not needed.');
 if(!Array.isArray(value.evidence)||value.evidence.length<1||value.evidence.length>10)return fail('VISIT_REPORT_EVIDENCE_REQUIRED','Add one to ten evidence references for the visit outcome.');
 const evidence:Array<{type:string;reference:string}>=[],seen=new Set<string>();
 for(const item of value.evidence){
  if(!object(item)||unknownKeys(item,['type','reference']))return fail('VISIT_REPORT_EVIDENCE_INVALID','Provide an evidence type and reference.');
  const type=text(item.type,80,true),ref=text(item.reference,300,true);
  if(!type||!ref||seen.has(type+'\n'+ref))return fail('VISIT_REPORT_EVIDENCE_INVALID','Use distinct, nonempty evidence types and references.');
  seen.add(type+'\n'+ref);evidence.push({type,reference:ref});
 }
 const correctionReason=text(value.correctionReason,2000);
 if(correctionReason===undefined)return fail('VISIT_REPORT_CORRECTION_INVALID','Keep the correction reason within 2,000 characters.');
 return {valid:true,report:{workSummary,materialsDisposition:value.materialsDisposition as VisitCompletionReportInput['materialsDisposition'],materials,acknowledgement:{status:a.status as CustomerAcknowledgement['status'],personName,note,reference},evidence,correctionReason}};
}
