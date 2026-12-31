import {createWorker} from '../../agent.js';
export default createWorker({
 TEST_SAFE:async({assertActive,run,step})=>{
  await assertActive();
  return {status:'SUCCEEDED',output:{synthetic:true,runId:run.id,stepId:step.id}};
 }
});
