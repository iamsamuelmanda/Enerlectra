import type {WorkCentreItem} from '@/lib/operational-api';

export default function WorkResourceContext({work}:{work:WorkCentreItem}) {
  return <>
    {work.site && <div className="form-stack">
      <h3>Location</h3>
      <p style={{overflowWrap:'anywhere'}}>{work.site.name}{work.site.address && <><br/>{work.site.address}</>}</p>
    </div>}
    {work.asset && <div className="form-stack">
      <h3>Equipment</h3>
      <p style={{overflowWrap:'anywhere'}}>
        {work.asset.asset_type.replaceAll('_',' ')}<br/>
        {[work.asset.manufacturer,work.asset.model].filter(Boolean).join(' ')}
        {work.asset.serial_number && <><br/>Serial number: {work.asset.serial_number}</>}
      </p>
    </div>}
  </>;
}
