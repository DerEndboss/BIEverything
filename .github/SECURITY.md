# Security policy

BI Everything runs entirely in the browser and sends nothing anywhere, so the most relevant problems are parser bugs
that crash or hang the tab on a crafted file, and anything that could make the app or an exported report contact a
network, run script from file content, or leak file contents.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose **Report a
vulnerability**. Do not open a public issue for a security problem.

Include the affected version or commit, what you observed, and the smallest file or steps that reproduce it. Do not
attach files that contain private data.

You can expect an acknowledgement within a few days. Fixes are released as soon as they are verified, and the report is
credited unless you prefer otherwise.
