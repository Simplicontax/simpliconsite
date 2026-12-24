export type SplitMode='equal'|'custom';
export type Allocation={assistant:string;count:number};
export function allocateLeads(total:number,ids:string[],mode:SplitMode,inputs:Map<string,string>){
  const manual=ids.length>1&&mode==='custom';
  const plan:Allocation[]=ids.map((assistant,i)=>{
    const value=inputs.get(assistant)??'';
    const count=manual?(/^\d+$/.test(value)?Number(value):0):
      Math.floor(total/ids.length)+(i<total%ids.length?1:0);
    return {assistant,count};
  });
  const assigned=plan.reduce((sum,item)=>sum+item.count,0);
  const remaining=total-assigned;
  const valid=total>0&&remaining===0&&plan.length>0&&new Set(ids).size===ids.length
    &&plan.every(item=>Number.isSafeInteger(item.count)&&(!manual||/^\d+$/.test(inputs.get(item.assistant)??'')));
  return {plan,assigned,remaining,valid};
}
