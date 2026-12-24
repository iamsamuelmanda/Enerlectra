# GitLab-to-GitHub cutover inventory

Captured 24 December 2026 (CAT). GitLab main remains `d774df6e47e7041ae2aff6223897afcb0ba941c8`, the source of the cleaned GitHub candidate. No GitLab refs, merge requests, pipelines, or production deployments are cancelled or modified during reconciliation.

| GitLab MR | Exact source SHA | Target | Disposition |
| --- | --- | --- | --- |
| [!544](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/544) | 60fc940f69400125632e461b94c37c4296336440 | `main` | Covered by the clean GitHub cleanup and dependency candidate; no separate migration. |
| [!538](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/538) | 2129e228c4cc3e9ce025e6536c13697cdd084f2a | `fix/google-native-live-acceptance-24dec` | Active Platform stack; depends on !537 and includes !536. |
| [!529](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/529) | 0b375b1388a3ebddf428442a98893ef66d88955f | `main` | Active Platform QA; migrate first; signed-in pending. |
| [!534](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/534) | d4dd76a1815c79776470a22cac03e6ebe2c6dbcd | `main` | Active Platform receipt workflow; preserve as independent. |
| [!533](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/533) | e684dbefef5ee0f282a3c95c5a3cf87a728ad356 | `main` | Active Platform quote workflow; preserve as independent. |
| [!543](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/543) | 164ad2ced7700b6a7be816a4e5d6f616ebfd214b | `main` | Active Platform team workflow. |
| [!535](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/535) | 50cb0d5f4a24563f66fa674a040a1616bf5a223b | `feat/platform-quote-release` | Active Platform equipment stack; depends on !533. |
| [!542](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/542) | ce7d0b518855d6bd92445c3223e88ac544529d24 | `main` | Active Platform Home workflow. |
| [!541](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/541) | 4b0d58eb3a11b680cebc1baa7df23bef686986f5 | `feat/platform-equipment-release` | Active Platform visit dispatch; depends on !535. |
| [!540](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/540) | cbc2de371b2347e75f7eca1a13a991380535159a | `main` | Active Platform site workflow. |
| [!539](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/539) | 54ed972e707b589052d0c91966f848a9b9876f4b | `main` | Active Platform customer workflow. |
| [!537](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/537) | 482eeacd38786aa41963ac32205a90ca79047fff | `main` | Active Platform native Google work. |
| [!536](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/536) | 4a7e84d3d098668989d9948726b2e6bd65dc897f | `main` | Included in !538; preserve original. |
| [!517](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/517) | 30091c01331887d2a4ad7fa3c81a2a3b10eb302b | `feat/platform-payment-workflow` | Rebuilt as !533; original retained. |
| [!531](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/531) | 790e05d484b47028c167bcf74545c720166c1e04 | `feat/platform-payment-workflow-on-main` | Rebuilt as !534; original retained. |
| [!526](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/526) | 203385c9742acd89ef5b6e619e433c7fb18f6a82 | `feat/platform-quote-approval` | Rebuilt as !535; original retained. |
| [!528](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/528) | 964600b34b9f2cdf425e3d7760b743ccd35b83c0 | `main` | Payment release superseded by merged !532; original retained. |
| [!516](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/516) | ce08eaa1aa7312e147b8a7cf0139cd4b70b5d410 | `main` | Payment release superseded by merged !532; original retained. |
| [!523](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/523) | ae772f5f1948b0115b73e3376af56e4647968e24 | `feat/platform-payment-workflow` | Receipt release rebuilt as !534; original retained. |
| [!522](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/522) | 705feca2b3893c9a08e0bbc911c806ccf54c3ed8 | `fix/tools-cleanup` | Earlier native Sheets branch; verify remaining differences against main and !537/538. |
| [!521](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/521) | f47378098d9a4b12762206dbdd2fe4aba5693df0 | `main` | Earlier Gmail branch; verify remaining differences against main and !537/538. |
| [!514](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/514) | 5a36b6b5ec3767b01b45ffd988ffcefc84c3b438 | `main` | Earlier connected tools branch; verify remaining differences against main and !538. |
| [!509](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/509) | 29c4e1f10302e9472653679c1124e04b9ba6ebb7 | `main` | Market paused; preserve original branch and exact SHA. |
| [!513](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/513) | 0ee181cc5e7276cbf21d37c12866e4bf61b2d5a0 | `main` | Sites changes included in merged !515; original retained. |
| [!512](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/512) | 910780ea96b129eb2060bcd2632bd5b2c8087d6f | `main` | Historical signed-in repair; reconcile against current test gate before closing. |
| [!511](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/511) | 01568134dc6c9ee05df052754bbcbfdd762ae010 | `main` | Market paused; earlier combined CI repair retained. |
| [!506](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/506) | bae2feacaa89a4cbf640c38d65f1410b8154c76c | `market/opportunity-research` | Market paused; preserve evidence and handoff. |
| [!505](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/505) | 71cd54220a39d6d2fb1d7e6074f5aee0b56a703f | `main` | Market paused; preserve search. |
| [!501](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/501) | 5a7fa74edc9c8c6a31c63877cdf099bbbb61a394 | `market/rfq-pack-sourcing` | Market paused; preserve delivery proof. |
| [!500](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/500) | dcbe003e69be016fbf7919a0e894f22f3d2e0ea0 | `market/demand-finder` | Market paused; preserve RFQ sourcing. |

Every open MR remains preserved in GitLab. Migrate the approved Platform stacks as separate GitHub changes against the clean base; retain Market as paused. The GitHub candidate must not be released or connected to hosting before protected signed-in verification.
