# Third-party notices

This package depends on:

## @deepseek-ai/dsh-credentials

- Version: 0.1.7-alpha.1
- License: MIT
- Source: https://www.npmjs.com/package/@deepseek-ai/dsh-credentials
- Use: Resolving the embedding and rerank API Keys through the official credential reference seam at retrieval time.

## @deepseek-ai/schemastery

- Version: 3.18.3
- License: MIT
- Source: https://www.npmjs.com/package/@deepseek-ai/schemastery
- Use: Declaring the plugin's live `Config` schema for embedding and rerank settings.

## @modelcontextprotocol/sdk

- Version: 1.30.0
- License: MIT
- Source: https://www.npmjs.com/package/@modelcontextprotocol/sdk
- Use: Streamable HTTP server and transport for the `/knowledge/mcp` external endpoint (KB-07).

## zod

- Version: 4.4.3
- License: MIT
- Source: https://www.npmjs.com/package/zod
- Use: Runtime validation of base, rule, session, document, chunk and vector records persisted in the two storage domains.

## Scope

This package ships no embedding model assets and no model weights, so it carries no
model license obligations. Only the plugin's own runtime dependencies are listed above.
The two `@deepseek-ai/*` entries are official Harness packages installed as ordinary
runtime dependencies of this plugin; the remaining official Harness/Cordis framework
packages are peer dependencies owned by the Harness installation, not redistributed
here. Embedding and rerank providers are reached over HTTP at runtime and are deployed
and licensed by the operator; see `docs/design/knowledge/plan.md`.
