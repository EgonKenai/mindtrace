# Local Qwen Diagnostics

Run `pnpm diagnose:qwen` (or `pnpm diagnose:qwen --offline`) for ten offline scenarios using the production Qwen adapter and error classifier. No network request is made, even when real credentials exist in the shell. The fixed successful response also passes the production output schema and safety validator.

Live mode is opt-in: `pnpm diagnose:qwen --live`. Set `AI_PROVIDER=qwen`, `QWEN_API_KEY`, `QWEN_MODEL` and `QWEN_BASE_URL` in the shell first. The tool does not load local environment files. Never paste keys into commands committed to the repository. Configuration output contains presence flags only.

Live mode sends at most one HTTP request, disables retries and redirects, and has a 30-second deadline. It uses fixed fictional low-risk text. One accepted real request may incur provider charges. Missing/invalid configuration or CI execution prevents live calls. A successful live result exits 0 only after local output schema and safety validation. Failures exit non-zero; an offline run exits 0 when all expected classifications pass.

The script reuses the existing Provider, input minimizer, deterministic safety routing and output validator. Only a caller-specific `maxAttempts: 1` changes the attempt count; production defaults and Demo limits remain unchanged. It does not call the Demo API, Firebase or CloudBase, and persists no input/output. Diagnostics contain only safe categories, HTTP status, counts, timing and validation outcomes; no endpoint, key, prompt, user content or raw response is printed.

The diagnostic entry and runner are excluded from Docker build context and are not in the deployment ZIP packager's explicit script list. They are not imported by application routes or startup code. They require a local Node runtime supporting the same TypeScript transform and module hooks used by `smoke:qwen`.
