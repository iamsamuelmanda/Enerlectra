// A small editorially reviewed public projection. The observation collector
// cannot modify this projection or turn its evidence into an action.
export function readCuratedMarketReviews() {
  return {
    coverage: 'CURATED_SOURCE_PREVIEW' as const,
    checkedOn: '2026-12-28',
    items: [
      {
        id: 'zm:zppa:egp:33463076',
        title: 'Evelyn Hone College solar tender',
        finding: 'Bids close at 10:00 on 11 January 2027, Lusaka time.',
        explanation: 'On 28 December 2026 the ZPPA e-GP tender page showed 10:00 on 11 January 2027 as the deadline for online bids, with bids opened at 10:30 the same day. On 12 December it showed 13:00 on 5 January, so the deadline was moved. Questions closed on 22 December 2026. The page states no participation fee, a bid securing declaration, and two lots (Administration Block 2 and Business Block). It does not state the system size.',
        nextStep: 'Register as a supplier on ZPPA e-GP, download the bid documents there for the system size and specification, and submit online before 10:00 on 11 January 2027.',
        opportunityStatus: 'OPEN',
        confirmedDeadline: '2027-01-11T08:00:00.000Z',
        sources: [
          { label: 'ZPPA tender workspace', url: 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076' },
          { label: 'Official competition notice, page 2', url: 'https://eprocure.zppa.org.zm/epps/notices/viewPublishedContractNotice.do?documentId=33503171&extId=33503168&isNational=false&lang=en&noticeId=33503168&noticeType=302&resourceId=33463076#page=2' },
        ],
      },
      {
        id: 'zm:rea:ascent-rbf:first-call',
        title: 'REA ASCENT: first financing window',
        finding: 'The published deadline has passed.',
        explanation: 'This call covered providers of solar home systems and clean cooking. The wider programme includes mini-grids, but that does not make them eligible for this window. The programme allocation is not an award to an applicant.',
        nextStep: 'Do not treat this call as an open lead. Check REA for a new or explicitly reopened window before qualifying it.',
        opportunityStatus: 'PUBLISHED_WINDOW_ELAPSED',
        confirmedDeadline: null,
        sources: [
          { label: 'REA first call, pages 1–2', url: 'https://www.rea.org.zm/wp-content/uploads/2026/11/EOI-RBF-FACILITY-ASCENT-ZAMBIA-PROGRAM-27.10.26.pdf#page=2' },
        ],
      },
    ],
  };
}
