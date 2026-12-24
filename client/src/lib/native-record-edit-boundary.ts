import {createContext,useContext,useLayoutEffect,useRef} from 'react';

// A child editor can outlive focus and must block an already-pending reread.
export const NativeRecordEditBoundary=createContext<((token:symbol,active:boolean)=>void)|null>(null);

export function useNativeRecordEdit(active:boolean){
  const report=useContext(NativeRecordEditBoundary);
  const token=useRef(Symbol());
  useLayoutEffect(()=>{
    if(!report||!active)return;
    const id=token.current;
    report(id,true);
    return ()=>report(id,false);
  },[report,active]);
}
