# Operação

## Fase 0

Para iniciar o gateway: `docker compose -f server/docker-compose.yml up --build` e consultar `http://localhost:8080/v1/health`. O serviço só é exposto no loopback. A resposta informa `data_version: null` e `sources: []` enquanto não houver dados importados.

### Versões escolhidas

As escolhas foram consultadas em 28/10/2026 nas fontes oficiais. Elas não implicam que os componentes de fases futuras já estejam integrados.

| Componente | Versão | Referência |
|---|---|---|
| Go e imagem de build | 1.27.3, `golang:1.27.3-alpine3.24` | [Go](https://go.dev/dl/), [imagem oficial](https://hub.docker.com/_/golang) |
| Rust, rustfmt e clippy | 1.99.1 | [Rust releases](https://doc.rust-lang.org/releases.html) |
| Node no CI | 24.22.1 | [Node.js](https://nodejs.org/en/download) |
| Staticcheck | 2026.2.2 / v0.8.2 | [Releases oficiais](https://github.com/dominikh/go-tools/releases) |
| TypeScript / ESLint | 6.0.3 / 10.13.0 | [typescript-eslint](https://typescript-eslint.io/getting-started/), [ESLint](https://eslint.org/version-support/) |
| GitHub Actions | checkout v7, setup-go v7, setup-node v7 | [checkout](https://github.com/actions/checkout/releases), [setup-go](https://github.com/actions/setup-go), [setup-node](https://github.com/actions/setup-node) |
| Verificação de segredos | gitleaks-action v3 | [Documentação](https://github.com/gitleaks/gitleaks-action) |

As versões das dependências web estão fixadas em `sdk/web/package-lock.json`. A Action do Gitleaks exige licença própria para contas de organização; o repositório indicado é de conta pessoal.

### Verificação de aceite

- `docker compose -f server/docker-compose.yml config`: configuração validada localmente.
- SDK web: `npm ci`, `npm run lint` e `npm test` passaram localmente (Node 24.21.0).
- Execução do contêiner e HTTP 200: pendentes; o daemon Docker local estava indisponível.
- CI verde: pendente de execução no GitHub; o repositório remoto ainda não tinha commits ao iniciar a fase.
- Testes Go e Rust: pendentes se suas ferramentas não estiverem disponíveis localmente; consultar o resultado do CI antes de considerar a fase aceita.
- Caso fora do Brasil: pendente de uma funcionalidade geográfica ou de carregamento de perfis que possa ser verificada de ponta a ponta; os perfis da Fase 0 são apenas declarações.

Não há ainda medições de latência, consumo ou custo de produção. As metas das fases seguintes devem ser medidas quando os respectivos componentes existirem.
