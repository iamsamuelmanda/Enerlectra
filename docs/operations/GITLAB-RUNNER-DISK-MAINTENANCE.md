# Enerlectra GitLab runner disk maintenance

Use the GitLab job trace first. A Trivy failure to write or unpack the vulnerability database with `no space left on device` means the scan never completed. Check the individual job even when GitLab shows the pipeline green. Keep the required npm and authentication gates intact.

On the verified Enerlectra runner, measure root filesystem block and inode usage and inspect Podman under the GitLab-runner user. If fewer than 4 GiB are free, wait until jobs finish and check for active containers. Prefer reclaiming old unused images before considering capacity changes. Do not prune volumes, remove running containers, restart the instance, or expand the disk as part of cache maintenance. Record before and after free space, and rerun only the affected scan jobs one at a time.

The Trivy CI wrapper serializes downloads for this project and gives each process its own temporary cache and download area, cleaned after normal success or failure. It preserves the scan exit code and reports disk and inode headroom. It does not reuse stale vulnerability data or manipulate host storage. The runner may still need image maintenance independently of Trivy.

References: [GitLab runner cache maintenance](https://docs.gitlab.com/runner/executors/docker/) · [Podman image pruning](https://docs.podman.io/en/stable/markdown/podman-image-prune.1.html).
