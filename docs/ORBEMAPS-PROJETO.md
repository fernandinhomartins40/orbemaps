# OrbeMaps: a plataforma de mapas mundial que roda no dispositivo

> **Documento de projeto para o Claude Code (versão 6: OrbeMaps, Brasil primeiro com todas as camadas de endereço, local-first, rotas como prioridade nº 1 e acervo próprio).**
> Este arquivo descreve a visão, a arquitetura, os formatos de dados, os protocolos, os contratos da API, as metas de custo e de recursos e o plano de implementação em fases.
> O Claude Code deve **ler este documento inteiro antes de começar**, seguir as fases na ordem e validar os critérios de aceite de cada fase antes de avançar.
> **Nome comercial: OrbeMaps.** O produto é **mundial**, nascido no Brasil.
>
> **Escopo de implementação: Brasil primeiro.** Todas as fases até a 8 usam o perfil de região `brasil` (com `parana` para desenvolvimento rápido). **Tudo é construído pronto para o mundo desde a Fase 0**; o que começa pelo Brasil são apenas os **dados processados**. A expansão (América do Sul e depois o planeta) deve ser só ativar perfis de região e importadores, sem reescrever código.
>
> Regras "pronto para o mundo" (valem para todas as fases):
> - Nada de Brasil fixo no código: região, idioma, país, fuso, unidade de medida e normalizador de endereço vêm de configuração ou dos dados.
> - Formato de pacote, manifestos, células e IDs são globais desde o início (quadtree do planeta inteiro).
> - Normalizadores de endereço e importadores são plugins por país; o Brasil é só o primeiro.
> - Instruções de rota e textos do SDK com suporte a vários idiomas (pt-BR primeiro, inglês e espanhol já configurados).
> - Perfis `parana`, `brasil`, `america-do-sul` e `planeta` existem desde a Fase 0, mesmo que só os dois primeiros sejam processados.
> - Testes incluem pelo menos um caso fora do Brasil (por exemplo, um pequeno recorte de Portugal) para provar que nada depende do Brasil.

---

## 1. Visão

**O mapa deve viver no dispositivo, não no servidor.**

Os serviços de mapa tradicionais funcionam assim: o celular pede tudo ao servidor (tiles, busca, endereço da posição atual, rota) e cada pedido custa. O OrbeMaps inverte essa lógica:

1. O aplicativo usa o **GPS do próprio dispositivo** para saber onde está e baixa **pacotes geográficos** da região: **grafo de rotas**, mapa e índice de busca.
2. A partir daí, **calcular rotas, navegar curva a curva, renderizar, buscar e descobrir o endereço da posição atual acontece no próprio aparelho**, com zero chamadas ao servidor.

> **Prioridade nº 1 do projeto: rotas.** As aplicações que vão consumir a plataforma dependem principalmente de rotas. Por isso, toda a ordem das fases (seção 11) coloca rotas em primeiro lugar: primeiro no servidor, para entregar valor rápido, e logo em seguida no dispositivo.
3. Os pacotes são **arquivos imutáveis endereçados pelo conteúdo (hash)**, servidos por um CDN ou por armazenamento de objetos sem custo de saída de dados. Um pacote baixado uma vez nunca mais é baixado de novo, a não ser que mude, e nesse caso vem **apenas a diferença**.
4. O servidor do projeto fica pequeno. Ele publica o índice de pacotes (manifesto), atende chaves de API e resolve o que não cabe no aparelho: busca global, rotas para fora das regiões baixadas, matrizes grandes e otimização de entregas.

### 1.1 Diferenciais (preservar em todas as decisões)

| Diferencial | Como se materializa |
|---|---|
| **Mínimo de chamadas** | Depois do primeiro uso numa região, navegar, dar zoom, buscar localmente e fazer geocodificação reversa da posição GPS geram **zero requisições** |
| **Custo quase fixo** | Pacotes ficam em armazenamento de objetos sem tarifa de egress e com cache eterno no CDN. O servidor de API é uma VPS pequena |
| **Privacidade por arquitetura** | **A posição GPS nunca sai do aparelho.** O servidor, no máximo, sabe quais pacotes foram baixados, e mesmo isso costuma ser respondido pelo CDN |
| **Rotas no dispositivo** | Valhalla rodando dentro do app (Android e iOS) sobre os grafos baixados, com navegação curva a curva pelo Ferrostar. Rota e recálculo sem rede |
| **Offline nativo** | O que está no aparelho funciona sem internet: rotas, navegação, mapa, busca e endereço |
| **Atualização por diferença** | Pacotes têm versões, e o cliente baixa só o patch binário entre a versão que tem e a nova |
| **Pré-carregamento inteligente** | O SDK usa posição, velocidade e direção do GPS para baixar antes o que o usuário vai precisar, de preferência no Wi-Fi |
| **Mundial com profundidade local** | O mapa cobre o mundo inteiro. Em cada país, o índice de endereços pode ser enriquecido com dados oficiais, como o CNEFE do IBGE no Brasil |
| **Aberto** | Código open source e formatos documentados, para que qualquer pessoa possa hospedar a própria instância |

### 1.2 Regras inegociáveis

- **Nada de scraping, engenharia reversa ou cópia** de Google Maps, Apple Maps, Waze, HERE ou qualquer serviço proprietário. Também não usar imagens de satélite sem licença que permita derivação.
- **O GPS nunca é enviado ao servidor** pelo SDK, nem em logs, telemetria ou analytics. A única exceção é a **confirmação de endereço** (seção 6.5.6): opcional, com consentimento explícito, e só o ponto do endereço confirmado, nunca trajeto. Recursos futuros que precisem de localização (por exemplo, trânsito) seguem a mesma regra: opcionais, explícitos e anonimizados.
- Atribuição correta das fontes (seção 13).
- Não reinventar o que já é excelente: o **renderizador é o MapLibre** (GL JS e Native). A inovação está em **como os dados chegam, são guardados e são consultados**.

---

## 2. Arquitetura geral

```
 ┌───────────────────────── BUILD (fora da VPS) ───────────────────────────┐
 │ Planeta OSM / build diário Protomaps (PMTiles z0–15)                     │
 │ + endereços (OSM, OpenAddresses/Overture, IBGE CNEFE no Brasil)          │
 │        │                                                                 │
 │        ▼                                                                 │
 │  Fatiador adaptativo ──► pacotes de mapa   (PMTiles por célula)          │
 │                     ──► pacotes de busca   (SQLite por célula)           │
 │                     ──► pacotes de rota    (tiles de grafo do Valhalla)  │
 │                     ──► pacote "mundo"     (z0–z6, cache eterno)         │
 │                     ──► manifestos hierárquicos + patches de versão      │
 └───────────────────────────────┬─────────────────────────────────────────┘
                                 │ upload (somente objetos novos)
                                 ▼
 ┌───────────── ARMAZENAMENTO DE OBJETOS + CDN (sem egress) ───────────────┐
 │  /p/{hash}.pack   imutável, Cache-Control: immutable, 1 ano             │
 │  /d/{de}_{para}.patch                                                   │
 │  /m/{versão}/root.json, /m/{versão}/{celula}.json                       │
 │  /style/, /fonts/, /sprites/, /sdk/                                     │
 └───────────────────────────────┬─────────────────────────────────────────┘
                                 │ HTTP GET (raramente)
                                 ▼
 ┌───────────────────────── DISPOSITIVO DO USUÁRIO ────────────────────────┐
 │  App ──► SDK OrbeMaps                                                     │
 │           ├─ núcleo em Rust (orbe-core): WASM na web, nativo no mobile│
 │           │   • gerenciador de pacotes (GPS → células, prefetch, LRU)   │
 │           │   • armazenamento local (OPFS na web, arquivos no mobile)   │
 │           │   • busca e reverso locais (SQLite)                         │
 │           │   • aplicação de patches e verificação de hash              │
 │           ├─ Valhalla embarcado (valhalla-mobile) → rotas locais        │
 │           ├─ Ferrostar → navegação curva a curva, recálculo             │
 │           └─ MapLibre (GL JS / Native) lendo tiles do armazenamento     │
 │              local por um protocolo próprio "orbe://"                 │
 └───────────────────────────────┬─────────────────────────────────────────┘
                                 │ só quando necessário, com chave de API
                                 ▼
 ┌───────────────────────────── VPS PEQUENA ───────────────────────────────┐
 │  Caddy ──► Gateway Go: chaves, limites, busca global, rotas de reserva  │
 │                        ├──► Valhalla (rede interna)                     │
 │                        └──► VROOM (otimização de entregas)              │
 └─────────────────────────────────────────────────────────────────────────┘
```

### 2.1 Quem faz o quê

| Camada | Responsabilidade | Custo |
|---|---|---|
| Build | Gerar pacotes, manifestos e patches | Máquina potente por algumas horas a cada atualização |
| Armazenamento + CDN | Entregar pacotes e assets | Armazenamento por GB/mês + leituras. Sem egress |
| Dispositivo | Rotas, navegação, renderizar, buscar, reverso, prefetch e cache | Zero para você |
| VPS | Chaves, busca global, rotas fora das regiões baixadas, matrizes grandes, otimização e estatísticas | Fixo |

---

## 3. O formato de pacote (o coração do projeto)

### 3.1 Células adaptativas

- O mundo é dividido por uma **quadtree no esquema de tiles XYZ**. Uma célula é identificada por `z/x/y`, por exemplo `8/94/146`.
- O fatiador começa no z6 e **divide uma célula em 4 enquanto o pacote dela passar do tamanho-alvo** (padrão de 8 MB comprimidos, configurável). Assim, oceano e deserto ficam em células enormes e leves, e uma metrópole fica em várias células pequenas.
- Cada célula-folha contém **todos os tiles do seu nível até o z15**. O cliente faz overzoom até o z20.
- O **pacote "mundo"** (z0–z6) é baixado uma única vez e guardado para sempre. Ele garante que o mapa nunca apareça em branco.

### 3.2 Conteúdo de um pacote

Um arquivo `.pack` é um contêiner simples:

```
[cabeçalho fixo]
  magic "ORBP", versão do formato, id da célula (z/x/y), versão dos dados,
  tipos de seção presentes, offsets e tamanhos, hash BLAKE3 de cada seção
[seção TILES]   arquivo PMTiles v3 com os tiles da célula (já comprimidos)
[seção GEO]     banco SQLite (busca, reverso e POIs da célula), comprimido com zstd
[seção ROUTE]   tiles de grafo do Valhalla da célula (ver seção 7.2)
[seção META]    JSON curto: fontes, licenças, bbox, estatísticas
```

Regras:

- **O nome do arquivo é o hash do conteúdo** (`/p/{blake3}.pack`). O conteúdo é imutável e pode ter cache eterno em qualquer camada.
- As seções podem ser baixadas separadamente via HTTP Range (por exemplo, só TILES num relógio, ou TILES + GEO num celular). O cabeçalho tem tamanho fixo e é lido primeiro.
- **O cliente sempre verifica o hash** antes de usar um pacote.
- O formato deve ser documentado em `docs/FORMATO-PACOTE.md`, com versionamento e testes de compatibilidade.

### 3.3 Manifestos hierárquicos

Um manifesto único do mundo seria grande demais. Por isso:

- `/m/{versão}/root.json` (poucos KB) lista as células z6 que existem, com o hash do sub-manifesto de cada uma, e as URLs de estilo, fontes e pacote mundo.
- `/m/{versão}/6/{x}/{y}.json` lista a subárvore de células-folha daquela região, com `hash`, `tamanho` por seção, `bbox` e `patches_de` (de quais versões anteriores existe patch).
- O `root.json` da versão vigente é apontado por `/m/latest`, que é o **único objeto mutável** (TTL curto, ETag). Todo o resto é imutável.

### 3.4 Atualizações por diferença

- A cada build, para cada célula que mudou, gerar o patch binário entre a versão anterior e a atual (por exemplo, com `zstd --patch-from`, a validar na Fase 7). Os patches são guardados para as **N últimas versões** (padrão: 4).
- O cliente que tem a versão A e precisa da C baixa o patch A→C, se existir. Caso contrário, baixa o pacote completo.
- Uma célula que não mudou mantém o **mesmo hash**, e o cliente não baixa nada.

---

## 4. Protocolo do cliente (como o SDK minimiza chamadas)

### 4.1 Primeiro uso

1. Baixar o `root.json` (KB) e o pacote mundo (alguns MB, cache eterno).
2. Ler a posição GPS, com permissão do usuário. Sem GPS, usar o centro informado pelo app.
3. Baixar o sub-manifesto da célula z6 atual, achar a célula-folha que contém a posição e baixar os pacotes do **anel**: a célula atual e as vizinhas que intersectam a viewport mais uma margem.
4. O mapa já aparece com o pacote mundo enquanto os pacotes detalhados chegam, e o MapLibre redesenha quando eles ficam prontos.

### 4.2 Uso contínuo (zero chamadas na região)

- Os tiles são servidos ao MapLibre pelo protocolo `orbe://`, que lê do armazenamento local, sem rede.
- O reverso da posição GPS ("você está na Rua X, 120") é consultado no GEO local.
- A busca roda primeiro no GEO local (células baixadas). Só vai ao servidor se o usuário pedir algo fora delas ou se não houver resultado local bom (seção 6).

### 4.3 Prefetch guiado pelo GPS

O gerenciador recebe atualizações de posição (com frequência reduzida para economizar bateria) e calcula:

- **Parado ou andando devagar (até 10 km/h):** anel de 1 célula ao redor.
- **Em movimento:** um cone à frente na direção do deslocamento, com alcance proporcional à velocidade (por exemplo, 10 minutos à frente).
- **Com rota ativa:** o corredor da rota (buffer de 1 a 2 km) é baixado inteiro antes de começar.
- **Políticas configuráveis pelo app:** baixar pacotes grandes só no Wi-Fi, limite de dados móveis por dia, não baixar com bateria abaixo de X%.

### 4.4 Armazenamento local

- **Web:** OPFS (Origin Private File System) com `navigator.storage.persist()` solicitado. Fallback em IndexedDB.
- **Android/iOS:** diretório de dados do app.
- **Orçamento de espaço** configurável (padrão de 500 MB). Remoção por LRU, exceto para regiões **fixadas** pelo usuário ou pelo app (por exemplo, "minha cidade" e "baixar para offline").

### 4.5 Verificação de atualização

- No máximo uma vez a cada 24 h (configurável): `GET /m/latest` com ETag, que costuma responder 304.
- Se houver versão nova, o cliente compara os hashes **apenas das células que tem localmente** e baixa patches em segundo plano.

### 4.6 Meta de chamadas (medida pelo SDK em modo debug)

| Situação | Requisições ao seu servidor (VPS) | Requisições ao CDN |
|---|---|---|
| Primeiro uso numa cidade | 0 | ≈ 3 a 12 |
| Uso diário na mesma cidade | 0 | 0 a 1 (checagem de versão) |
| Cálculo de rota e navegação dentro das regiões baixadas | 0 | 0 |
| Recálculo de rota quando o motorista erra o caminho | 0 | 0 |
| Viagem de 300 km | 0 a 1 (só se o destino estiver fora dos pacotes) | dezenas de pacotes, pré-carregados pelo corredor da rota |
| Busca local | 0 | 0 |
| Busca global (outra cidade ou país) | 1 | 0 |

---

## 5. Renderização

- Usar **MapLibre GL JS** (web) e **MapLibre Native** (Android e iOS), com o estilo do Protomaps Basemaps adaptado: claro, escuro e rótulos no idioma do dispositivo, com fallback para `name`.
- **Web:** registrar o protocolo com `maplibregl.addProtocol('orbe', ...)`. O handler pede o tile ao núcleo WASM, que localiza em qual pacote local o tile está e devolve os bytes.
- **Mobile:** o mecanismo exato para entregar tiles locais ao MapLibre Native (arquivo PMTiles local, servidor HTTP local em loopback, ou outro suportado pela versão atual) deve ser **pesquisado na documentação vigente do MapLibre Native** e decidido na Fase 5. O resultado vai para a seção 14.
- Fontes e sprites são incluídos no SDK ou no pacote mundo, para que não haja dependência de rede depois da instalação.
- O endereço da posição atual aparece num marcador próprio, calculado localmente.

---

## 6. Busca e endereços

### 6.1 Índice local (seção GEO de cada pacote)

Um SQLite por célula, com:

- `streets`: nome, nome normalizado, localidade e geometria simplificada.
- `addresses`: rua, número, bairro, cidade, região, CEP/código postal e lat/lon.
- `places`: POIs com categoria própria.
- `admin`: localidades que intersectam a célula.

Índices: FTS5 (`unicode61 remove_diacritics 2`, `prefix='2 3 4'`) e R*Tree.

A busca local consulta todos os pacotes GEO presentes, junta os resultados e ordena por relevância e distância da posição GPS.

### 6.2 Normalização por país (plugável)

- Uma interface `AddressNormalizer` por país, com uma implementação genérica (Unicode e abreviações comuns por idioma).
- **Brasil é a primeira implementação completa:** R./Av./Al./Tv./Rod., "s/n", CEP `\d{5}-?\d{3}`, números romanos e por extenso (XV ↔ Quinze), UF.
- Outros países entram com o tempo, abertos a contribuições.

### 6.3 Fontes de endereços (em camadas)

Cada fonte é um importador no build. Quando duas fontes descrevem o mesmo endereço, vale a prioridade: **base oficial > Overture/OpenAddresses > OSM**.

| Camada | Fonte | Quando entra |
|---|---|---|
| Base | OpenStreetMap (ruas, números, POIs) | Fase 1 (Brasil) |
| Oficial Brasil | IBGE CNEFE 2022 | Fase 6 (Brasil) |
| Agregadores abertos | Overture Maps (endereços) e OpenAddresses | Fase 6 para o Brasil, se agregarem algo além do CNEFE; Fase 9 para o mundo |
| Oficiais de outros países | Ex.: NAD (EUA), BAN (França), BAG (Holanda), G-NAF (Austrália), National Address Register (Canadá), Catastro (Espanha) | Fase 9, país a país, conforme a demanda dos apps |
| Nomes de lugares | GeoNames e Who's On First | Fase 6 (Brasil) e Fase 9 (mundo) |
| Sem endereço formal | Plus Codes (Open Location Code), para áreas rurais e comunidades | Fase 6 como recurso de busca e exibição |

- **Licenças:** cada importador registra a licença e a atribuição exigida pela fonte. O Claude Code deve conferir a licença de cada fonte **antes** de escrever o importador, e o build falha se uma fonte não tiver licença registrada.

### 6.4 Busca global no servidor

Para consultas fora das células locais, `GET /v1/search?q=...` no gateway.

- Índice global de **nomes**: países, regiões, cidades, bairros, ruas e POIs relevantes. Ele é bem menor que um índice global de endereços.
- O índice completo de endereços fica **fragmentado por país** em SQLite no disco da VPS, aberto sob demanda com mmap. Começar pelos países habilitados em configuração e expandir conforme o disco permitir.
- O resultado inclui a **célula** de cada item. Assim o cliente baixa o pacote dela e, a partir daí, tudo vira local.

### 6.5 Endereços do Brasil em detalhe: CEP, numeração, nomes de ruas, cidades pequenas e zona rural

Nenhuma fonte resolve sozinha. O OrbeMaps combina fontes nacionais (que cobrem **todos os municípios**, inclusive os pequenos), fontes municipais (onde existirem) e o **aprendizado com os próprios apps**. Todas entram no acervo (seção 9.2) e são cruzadas na base mestre.

> Dados levantados em 2026-10. O Claude Code deve **conferir licença, layout e data de cada fonte antes de escrever o importador**.

#### 6.5.1 Fontes nacionais (cobrem os 5.570 municípios)

| Fonte | O que traz | Uso no OrbeMaps | Limite |
|---|---|---|---|
| **IBGE CNEFE 2022** | 106,8 milhões de endereços com logradouro, número, complemento, localidade, CEP, tipo de imóvel e nome de estabelecimentos; camada de pontos com coordenadas (publicada em 2024) | **Base principal** de número, CEP e posição | Retrato de 2022. 24,4 milhões (22,8%) sem número, concentrados em GO, BA, MG e em Brasília pelo padrão de endereçamento do DF; 2,7 milhões em ruas sem nome |
| **IBGE Base de Faces de Logradouros 2022** | Segmentos de quadra com tipo, título e nome do logradouro, em 5.568 municípios + DF + Fernando de Noronha, em SHP por UF e município | **Nomes de ruas oficiais** e geometria nas áreas urbanas e aglomerados rurais | Edição preliminar; **não tem faixas de numeração** |
| **Receita Federal – CNPJ (dados abertos, mensal)** | Endereço de cada estabelecimento: tipo de logradouro, logradouro, número, complemento, bairro, CEP e município | **CEPs e números recentes** (empresas abertas depois de 2022) e nomes de ruas atualizados | Sem coordenadas; precisa ser geocodificado contra a base mestre; conferir o layout oficial |
| **OpenStreetMap** | Ruas, nomes, números e POIs, atualizados diariamente pela comunidade | Geometria das vias, roteamento e atualizações rápidas | Cobertura irregular de números e de cidades pequenas |
| **Correios e-DNE** (pago, opcional) | Mais de 1,3 milhão de CEPs, nomes oficiais de ruas das capitais e de cidades com mais de 50 mil habitantes; atualização quinzenal | CEP sempre atualizado **no servidor** | Licença restrita (R$ 2.950 Básico / R$ 6.950 Master no levantamento); provavelmente não pode ser redistribuído nos pacotes |
| **Querido Diário** (Open Knowledge Brasil) | Diários oficiais municipais pesquisáveis, com API | Detectar **leis de denominação e renomeação de ruas** ("denomina logradouro...") e ruas novas de loteamentos | Cobertura parcial de municípios; texto livre, exige extração |

#### 6.5.2 Fontes municipais (onde existirem)

Exemplos confirmados no levantamento:

| Cidade | Fonte | Conteúdo | Licença / situação |
|---|---|---|---|
| São Paulo | GeoSampa – base do IPTU | Mais de 3 milhões de registros com endereço do imóvel e lote | Formato aberto; confirmar licença |
| Belo Horizonte | CKAN PBH – `logradouro` | Logradouros com tipo, nome e geometria (CSV, 2024) | CC-BY |
| Goiânia | Dados abertos – segmentos de logradouro | Geometria dos logradouros (SHP) | CC-BY; última atualização 2018 |
| Fortaleza | IDE da SEFIN – quadras fiscais | 377.451 endereços (usados numa importação para o OSM) | Permissão explícita ao OSM; confirmar para o nosso uso |
| Curitiba | IPPUC | Ortofotos 2019 e base cartográfica via serviços REST/WCS | Numeração não confirmada; solicitar |

Estratégia para os municípios:

- Manter `build/sources/municipios.yml` com uma linha por município: fonte, URL, licença, data da última cópia e o que cobre (nomes, números, lotes). Começar pelas capitais e cidades com mais de 100 mil habitantes.
- Para municípios sem dados abertos, usar **pedidos pela Lei de Acesso à Informação** (modelo de pedido em `docs/LAI-MODELO.md`) solicitando cadastro de logradouros, numeração e lotes.
- **Programa de parceria com prefeituras:** oferecer o OrbeMaps (mapa, busca e rotas) gratuitamente para a prefeitura em troca do cadastro atualizado de logradouros e numeração. Para cidades pequenas, que raramente têm portal de dados, essa é a forma mais realista de obter dados oficiais.

#### 6.5.3 Cidades pequenas

Mesmo sem nenhum dado municipal, toda cidade pequena tem no OrbeMaps:

1. **Nomes de ruas** pela Base de Faces do IBGE + OSM.
2. **Endereços com número e coordenada** pelo CNEFE.
3. **CEPs e números recentes** pelos endereços do CNPJ.
4. **Ruas novas e renomeações** pelos diários oficiais (Querido Diário), quando o município estiver coberto.
5. **Confirmações dos apps** (seção 6.5.6), que corrigem e completam com o uso.

#### 6.5.4 Estradas rurais e endereços rurais

| Fonte | O que traz | Uso | Limite |
|---|---|---|---|
| **OpenStreetMap** | Estradas vicinais, trilhas e acessos mapeados pela comunidade | Base da malha rural e do roteamento | Lacunas grandes em algumas regiões |
| **Microsoft Road Detections** | Cerca de 54,2 milhões de km de estradas detectadas por IA em imagens aéreas de 2020–2022, no mundo todo, licença ODbL | **Detectar estradas que faltam** no OSM; candidatas a inclusão no grafo | Sem tipo de via, sem nome e sem data por trecho |
| **IBGE BC250 (2023)** | Base cartográfica 1:250.000 com trechos rodoviários e tipo de revestimento, atualizada com imagens e o Censo Agropecuário | Classificar **pavimentado × terra** e validar a malha principal | Escala grossa; omite vias pequenas e nomes detalhados |
| **DNIT (SNV) e DERs estaduais** | Rodovias federais e estaduais com código (BR-277, PR-090) | Nomes e códigos oficiais de rodovias | Não cobre estradas municipais |
| **CAR / SICAR** | 8,4 milhões de imóveis rurais com perímetro e município (snapshot de julho de 2026) | Saber **onde fica cada propriedade** para endereços rurais e entregas | O SICAR não publica licença nem termos de uso: **validar juridicamente antes de usar** |
| **CNEFE 2022** | Endereços rurais com coordenadas | Pontos de domicílios e estabelecimentos rurais | Muitos sem número |
| **Plus Codes** | Código curto para qualquer coordenada | "Endereço" para sítios, fazendas e comunidades sem endereço formal | Não substitui o endereço oficial |

Regras para estradas rurais:

- Trechos vindos só da detecção por IA entram no grafo com a marca `origem=deteccao`, custo mais alto no roteamento e superfície `terra`, até serem confirmados (pelo OSM, pela BC250 ou pelo uso dos apps).
- O build gera um **relatório de lacunas** por município (estradas detectadas que não existem no OSM) para a comunidade e para a equipe revisarem e, quando confirmadas, contribuírem ao OSM.
- O roteamento rural considera superfície e trafegabilidade (terra × asfalto) e permite ao app evitar estradas de terra.

#### 6.5.5 Regras de mescla e confiança

- Cada endereço da base mestre tem `fontes[]`, `confianca` (0–1) e `precisao` (`porta` | `lote` | `interpolado` | `rua` | `localidade`).
- Prioridade: **confirmação dos apps > cadastro municipal > CNEFE > CNPJ geocodificado > OSM > interpolação**.
- **Nome de rua:** quando as fontes discordam, vence a fonte oficial mais recente (diário oficial > cadastro municipal > e-DNE > Base de Faces > OSM). Divergências vão para uma fila de revisão.
- **Interpolação de números:** usar os números conhecidos da mesma rua, lado par e ímpar separados, e a numeração métrica quando a cidade a adotar (o número aproxima os metros desde o início da rua). Resposta sempre marcada como `interpolado`.
- **CEP:** CNEFE + CNPJ + OSM formam a base aberta (que pode ir nos pacotes). Se o e-DNE for contratado, ele é usado **só no servidor**, conforme a licença.
- **Proibido:** montar base consultando ViaCEP, BrasilAPI, o site dos Correios ou qualquer serviço de terceiros de forma automatizada.

#### 6.5.6 Aprendizado com os apps (o diferencial)

- Quando um usuário do app (entregador, motorista, cliente) **confirma** "é aqui", o SDK envia **apenas o ponto do endereço** (rua, número e coordenada), com consentimento explícito do usuário e do app, sem trajeto, sem identificador pessoal e sem horário preciso.
- Também é possível **reportar**: rua sem nome, nome errado, número fora do lugar, estrada fechada ou intransitável.
- As confirmações são agregadas: um endereço passa a `confirmado` depois de N confirmações independentes (padrão 3) próximas entre si. Os reportes passam por moderação antes de entrar na base mestre.
- Correções de dados que pertencem ao OSM podem ser devolvidas à comunidade (respeitando as regras de edição do OSM).

---

## 7. Rotas (prioridade nº 1)

### 7.1 Estratégia: não escrever um roteador do zero

Usar o **mesmo motor (Valhalla) no servidor e no dispositivo**. Assim as rotas são idênticas nos dois lados, o formato do grafo é um só e o fallback entre local e servidor é transparente.

- **Servidor:** Valhalla em Docker (seção 8).
- **Dispositivo (Android e iOS):** **valhalla-mobile**, projeto aberto que compila o Valhalla como biblioteca estática para iOS e compartilhada para Android, publicado no Maven Central e como Swift Package. Ele usa um fork do Valhalla, então **verificar qual versão do Valhalla esse fork acompanha e usar a mesma no servidor e no build dos tiles de grafo**, para que os dados sejam compatíveis.
- **Navegação curva a curva:** **Ferrostar**, SDK aberto (licença BSD) com núcleo em Rust e UI nativa em SwiftUI e Jetpack Compose. Ele cuida do estado da navegação, de detectar quando o usuário sai da rota, do recálculo e das instruções, e aceita roteamento offline próprio. Também tem suporte a web e React Native, a confirmar na documentação atual.
- **Web:** o Valhalla não roda no navegador neste plano. O SDK web usa rotas do servidor, e a navegação web usa o Ferrostar web, se servir.
- **Referência de viabilidade:** já existem produtos que combinam exatamente Valhalla no aparelho + Ferrostar + MapLibre/PMTiles com pacotes de território offline. Isso mostra que o caminho funciona. O nosso diferencial está no protocolo de pacotes guiado pelo GPS, nos patches, no custo e em ser aberto.

### 7.2 Grafo de rotas dentro dos pacotes

O Valhalla já guarda o grafo **dividido em tiles e em níveis hierárquicos**: um nível de rodovias em tiles grandes, um nível de vias arteriais em tiles médios e um nível de vias locais em tiles pequenos. Isso resolve o problema de "rotas que atravessam muitas regiões":

- **Seção ROUTE de cada pacote:** os tiles do nível **local** do Valhalla que cobrem a célula.
- **Pacote de rotas de longa distância** (por país ou continente, baixado uma vez e atualizado por patch): os níveis de **rodovias e arteriais**. Com ele, o aparelho calcula uma rota de 500 km tendo o detalhe local só na origem, no destino e no corredor.
- O gerenciador monta, no armazenamento local, a estrutura de diretórios de tiles que o Valhalla embarcado espera (ou um tar, se o valhalla-mobile suportar). A forma exata deve ser verificada na documentação ou no código do valhalla-mobile durante a Fase 3.
- Antes de calcular uma rota, o SDK garante que existem tiles locais para a origem, o destino e o corredor da rota. Se faltar algum, baixa os pacotes do corredor (primeiro pela malha de rodovias) e, se não houver tempo ou rede, usa o servidor.

### 7.3 Recursos de rota que as aplicações terão

| Recurso | Dispositivo | Servidor |
|---|---|---|
| Rota A→B (carro, moto, bike, a pé, caminhão) | ✅ | ✅ |
| Rota com paradas intermediárias | ✅ | ✅ |
| Alternativas de rota | ✅ | ✅ |
| Evitar pedágio, balsa e rodovias | ✅ | ✅ |
| Navegação curva a curva com voz e recálculo | ✅ (Ferrostar) | — |
| Instruções em português (e no idioma do aparelho) | ✅ | ✅ |
| Tempo estimado de chegada | ✅ | ✅ |
| Matriz de tempos e distâncias | ✅ pequena (até ~25×25) | ✅ grande |
| Isócronas | ✅ | ✅ |
| Map matching (rastro de GPS) | ✅ | ✅ |
| Otimização de entregas (ordem das paradas, janelas de horário, capacidade) | — | ✅ (VROOM, seção 7.4) |

### 7.4 Otimização de entregas (se as aplicações forem de logística)

- Usar o **VROOM** no servidor (otimizador aberto de roteirização, que usa o Valhalla para a matriz).
- Endpoint `POST /v1/optimize`: veículos, capacidade, jornadas, paradas com janelas de horário e tempo de serviço. A resposta traz a ordem das paradas e a rota de cada veículo.
- A rota resultante é enviada ao aparelho, que navega localmente com o Ferrostar.

### 7.5 Metas de rota no dispositivo (aparelho intermediário, a medir)

- Rota urbana de 10 km em < 300 ms.
- Rota de 300 km com o pacote de longa distância em < 1,5 s.
- Recálculo em < 300 ms.
- Diferença de distância em relação ao Valhalla do servidor (com os mesmos dados) de no máximo 1% em 95% dos casos, já que o motor é o mesmo.

---

## 8. API do servidor (VPS)

Base: `https://api.seudominio.com/v1`. Autenticação pelo header `X-API-Key`. Coordenadas em lat/lon WGS84, metros e segundos. Os erros usam um envelope único:

```json
{ "error": { "code": "rate_limited", "message": "...", "request_id": "..." } }
```

| Método | Rota | Descrição |
|---|---|---|
| GET | `/v1/search?q=&near=&country=&limit=` | Busca global. A resposta inclui `cell` |
| GET | `/v1/reverse?lat=&lon=` | Apenas como fallback. O SDK faz o reverso localmente |
| POST | `/v1/route` | Rota (mesmo formato de resposta do SDK local) |
| POST | `/v1/matrix` | Matriz de tempos e distâncias (grande) |
| POST | `/v1/isochrone` | Área alcançável (GeoJSON) |
| POST | `/v1/map-match` | Ajusta um rastro de GPS às ruas |
| POST | `/v1/optimize` | Otimização de entregas com VROOM (seção 7.4) |
| GET | `/v1/health` | Versão dos dados e status |
| GET | `/metrics` | Prometheus (somente rede interna) |

**Contrato de rota.** O SDK local e o servidor devolvem **o mesmo formato**, e o campo `computed_on: "device" | "server"` indica onde a rota foi calculada. A resposta também deve ser compatível com o modelo de rota do Ferrostar, para que qualquer rota possa ser navegada.

```json
// POST /v1/route
{ "locations": [{"lat":-25.43,"lon":-49.27},{"lat":-25.09,"lon":-50.16}],
  "mode": "car", "alternatives": 1, "avoid": ["tolls"], "language": "pt-BR" }
// resposta
{ "computed_on": "server",
  "routes": [{ "distance": 116000, "duration": 5400, "geometry": "<polyline6>",
    "legs": [{ "steps": [{ "instruction": "Pegue a BR-277 em direção a Ponta Grossa.",
      "distance": 1200, "duration": 60, "maneuver": "turn_right", "location": [-25.43,-49.27] }] }] }] }
```

`mode`: `car | motorcycle | bike | foot | truck`, mapeado para os costings `auto | motorcycle | bicycle | pedestrian | truck` do Valhalla.

Notas:

- **Pacotes, manifestos, estilos e SDK não passam pela VPS.** Eles vêm do armazenamento de objetos e do CDN e são **públicos**, porque os dados já são abertos. Isso maximiza o cache e zera o processamento. Se um dia for preciso restringir, colocar um worker de borda validando um token, com a chave de cache ignorando o token.
- O gateway em Go mantém chaves (hash SHA-256 em SQLite), escopos, token bucket em memória e cache LRU, como na versão anterior do projeto. Tudo atrás de interfaces, para permitir trocar por Redis no futuro.
- **Estatísticas sem rastrear pessoas:** o SDK pode enviar, se o app permitir, contadores agregados e anônimos (quantos tiles foram servidos localmente e quantas buscas foram locais). Esses números são a prova do diferencial "menos chamadas".

---

## 9. Custos e recursos (metas a medir)

### 9.1 Dados mundiais (Fase 9; referência a verificar no momento da implementação)

- O build diário do Protomaps para o planeta inteiro tem **cerca de 120 GB** (z0–z15), em um único PMTiles com licença ODbL. Ele pode ser usado como fonte dos pacotes de mapa, sem precisar gerar os tiles do zero.
- Gerar o próprio planeta com o Protomaps Basemaps leva menos de 3 h numa máquina com 64 GB de RAM e 1 TB de NVMe, segundo a documentação. Avaliar se vale a pena (customizações) ou se basta fatiar o build diário.
- Somando pacotes GEO, patches e versões, a estimativa inicial é de **300 a 600 GB** no armazenamento de objetos. O valor real deve ser medido na Fase 9.

### 9.2 Dados próprios, acervo e armazenamento

**Princípio:** o projeto **nunca consulta fontes externas ao vivo**. Todas as fontes são baixadas por completo, guardadas com versão e processadas do nosso lado. Se uma fonte deixar de existir, o serviço continua com a última cópia.

Três camadas de dados, todas nossas:

| Camada | Conteúdo | Onde fica |
|---|---|---|
| **Acervo bruto** | Cópia original de cada fonte, por data (`acervo/{fonte}/{AAAA-MM-DD}/` + `SOURCE.json` com URL, licença, hash e tamanho) | **Backblaze B2** (frio, compatível com S3) |
| **Base mestre** | Dados mesclados, deduplicados e enriquecidos, versionados (`base/{versão}/`) | **Backblaze B2** |
| **Pacotes** | O que os aparelhos baixam | **Cloudflare R2 + CDN** (sem egress) |
| **Segunda cópia** | Espelho do acervo e da base mestre (rsync semanal) | **Hetzner Storage Box** |
| **Serviço** | Índices da busca global, tiles do Valhalla, SQLite das chaves | Disco da **VPS** (somente o necessário para servir) |

Preços consultados em 2026-10 (**confirmar antes de contratar**): R2 a US$ 0,015/GB-mês sem egress; B2 a US$ 6,95/TB-mês com egress grátis até 3× o volume armazenado e via parceiros como a Cloudflare; Storage Box a €3,20 por 1 TB; volume de bloco extra na VPS Hetzner a €0,0572/GB-mês (bem mais caro que armazenamento separado, por isso o acervo não fica na VPS).

**Atualização periódica (rotina agendada):**

| Fonte | Frequência | Observação |
|---|---|---|
| OSM Brasil (Geofabrik) | Semanal (diário opcional via diffs) | Na Fase 9, o planeta completo |
| IBGE CNEFE e Base de Faces de Logradouros | Quando o IBGE publicar | Conferir a página do IBGE mensalmente |
| Receita Federal – CNPJ | Mensal | Endereços de estabelecimentos |
| Querido Diário | Semanal | Leis de denominação de ruas |
| Cadastros municipais (`municipios.yml`) | Conforme cada prefeitura | |
| Correios e-DNE (se contratado) | Quinzenal | Fica só no servidor |
| Microsoft Road Detections, BC250, DNIT/DERs, CAR | A cada nova publicação | Malha e endereços rurais |
| Overture Maps | A cada release | Fase 6 em diante |
| Demais fontes | Conforme a publicação de cada uma | |

Fluxo da rotina: baixar → verificar hash, tamanho e sanidade → gravar uma nova versão no acervo (nunca apagar a anterior) → gerar a base mestre → gerar pacotes → publicar. **Se uma fonte falhar ou vier com dados suspeitos** (queda grande de registros, arquivo corrompido), o build usa a versão anterior dela, registra um alerta e segue.

**Independência de terceiros:**
- O mapa é gerado por nós com o Planetiler a partir do OSM bruto. O build diário do Protomaps é só um atalho opcional.
- Manter **forks próprios** do Valhalla, valhalla-mobile, Ferrostar e MapLibre e guardar as imagens Docker e os binários usados em cada release.
- Todo acesso a armazenamento passa por uma interface S3-compatível. Trocar de provedor é só mudar a configuração.
- **Recuperação de desastre** documentada e testada: subir uma VPS nova a partir do B2 (ou da Storage Box) em poucas horas. Os aparelhos continuam funcionando enquanto isso, porque rotas e mapa estão neles.

### 9.3 VPS

| Escopo de rotas e busca global | VPS | Disco |
|---|---|---|
| Brasil (escopo inicial) | 4 vCPU, 8 GB | 80–150 GB NVMe |
| América do Sul | 4 vCPU, 8 GB | 150–250 GB NVMe |
| Planeta | 8 vCPU, 32 GB | 1 TB+ NVMe (medir) |

Metas de RAM em repouso: gateway < 150 MB e Valhalla limitado por `mem_limit`. O resto da memória fica para o cache de páginas do SO.

### 9.4 Dispositivo

- SDK web: núcleo WASM < 1,5 MB comprimido e carregado sob demanda.
- Pacote mundo: menos de 20 MB.
- Tempo até o primeiro mapa: < 2 s em 4G.
- Bateria: atualização de GPS para prefetch no máximo a cada 5 s em movimento, e suspensa quando parado.

---

## 10. Estrutura do repositório

```
orbemaps/
├── CLAUDE.md
├── LICENSE                     # MIT ou Apache-2.0
├── README.md
├── docs/
│   ├── ORBEMAPS-PROJETO.md     # este documento
│   ├── FORMATO-PACOTE.md       # especificação do .pack, manifestos e patches
│   ├── PROTOCOLO-CLIENTE.md    # ciclo de vida, prefetch, cache, atualização
│   ├── API.md
│   ├── INTEGRACAO.md           # web, Android, iOS, Flutter, React Native
│   └── OPERACAO.md             # build, upload, deploy, custos medidos, versões
├── build/                      # roda FORA da VPS
│   ├── slicer/                 # Rust ou Go: fatiador adaptativo → .pack
│   ├── geo/                    # gera a seção GEO por célula (OSM + endereços + CNEFE)
│   ├── route/                  # build dos tiles do Valhalla e separação por nível/célula
│   ├── patches/                # patches entre versões
│   ├── manifest/               # gera root.json e sub-manifestos
│   ├── publish/                # upload S3-compatível (só objetos novos) + troca de /m/latest
│   ├── regions/                # perfis: parana, brasil, america-do-sul, planeta
│   └── validate/               # verificações antes de publicar
├── core/                       # orbe-core (Rust)
│   ├── src/
│   │   ├── pack/               # leitura de .pack, verificação BLAKE3
│   │   ├── cells/              # quadtree, vizinhança, cone de prefetch, corredor
│   │   ├── store/              # trait de armazenamento (OPFS, arquivos)
│   │   ├── manager/            # orçamento, LRU, fixação, fila de downloads, políticas
│   │   ├── update/             # checagem de versão e aplicação de patches
│   │   ├── geo/                # busca e reverso locais (SQLite)
│   │   ├── normalize/          # normalizadores por país (br/ primeiro)
│   │   └── route/              # garante tiles do corredor, decide local × servidor
│   ├── bindings/wasm/          # wasm-bindgen
│   └── bindings/mobile/        # uniffi (Kotlin/Swift)
├── sdk/
│   ├── web/                    # orbemaps.js: MapLibre + core WASM + protocolo orbe://
│   ├── android/                # MapLibre Native + valhalla-mobile + Ferrostar
│   ├── ios/                    # MapLibre Native + valhalla-mobile + Ferrostar
│   ├── flutter/                # Fase 8
│   └── react-native/           # Fase 8
├── server/                     # VPS
│   ├── gateway/                # Go
│   ├── docker-compose.yml      # caddy, gateway, valhalla, vroom
│   └── caddy/Caddyfile
├── styles/                     # estilos claro e escuro, fontes, sprites
└── demo/                       # app web de demonstração com painel de "chamadas evitadas"
```

---

## 11. Plano de implementação em fases

> **Regra para o Claude Code:** implementar **uma fase por vez**. Ao final de cada fase, rodar os testes, verificar os critérios de aceite, atualizar `docs/` e apresentar um resumo antes de seguir. Quando uma decisão depender de versões ou APIs atuais de bibliotecas, consultar a documentação oficial e registrar a decisão na seção 14.

> **Ordem guiada pela prioridade nº 1: rotas.** As Fases 1 a 4 entregam rotas cada vez melhores: primeiro no servidor (semanas), depois no aparelho e offline. Mapa, busca e otimizações de protocolo vêm em seguida, apoiados na mesma estrutura de pacotes.

**Fase 0 – Esqueleto do monorepo**
Pastas, licença, README, CLAUDE.md, CI (lint e testes de Rust, Go e TS) e um gateway Go com `/v1/health`.
*Aceite:* CI verde e `docker compose up` com health 200.

**Fase 1 – Acervo do Brasil + rotas no servidor (valor imediato para os apps)**
Montar o acervo (seção 9.2): rotina que baixa o OSM Brasil, grava no B2 com versão e `SOURCE.json`, e espelha na Storage Box. Escolher a versão do Valhalla compatível com o fork usado pelo valhalla-mobile e fixá-la em todo o projeto. Gerar os tiles de grafo do Paraná para desenvolvimento e do Brasil inteiro para produção, a partir do acervo. Gateway com chaves de API, limites, `/v1/route`, `/v1/matrix`, `/v1/isochrone` e `/v1/map-match`, todos no contrato da seção 8 e em pt-BR. Demo web mínima que desenha a rota sobre um mapa PMTiles extraído do build do Protomaps.
*Aceite:* Curitiba → Ponta Grossa em < 300 ms; Curitiba → Recife funcionando; matriz 20×20 em < 1 s; instruções em português; testes de contrato da resposta; acervo com duas versões e restauração testada a partir da Storage Box.

**Fase 2 – Otimização de entregas (se os apps forem de logística)**
VROOM no compose e `POST /v1/optimize` (veículos, capacidade, jornadas, janelas de horário e tempo de serviço).
*Aceite:* 1 veículo e 50 paradas otimizados em < 3 s; 5 veículos e 200 paradas em < 15 s; resultado validado contra um caso montado à mão.

**Fase 3 – Pacotes de rota e o gerenciador de pacotes**
Especificar `FORMATO-PACOTE.md` (cabeçalho, seções e manifestos). No build, separar os tiles do Valhalla por nível: o nível local vai para a seção ROUTE de cada célula, e os níveis de rodovias e arteriais vão para o pacote de longa distância. Publicação incremental endereçada por hash. No `orbe-core` (Rust): pack, cells, store, manager e cálculo do corredor de uma rota. Descobrir no valhalla-mobile qual layout de tiles ele lê (diretório ou tar) e montar esse layout a partir dos pacotes.
*Aceite:* o perfil `parana` gera pacotes ≤ 8 MB; um script de teste monta, a partir dos pacotes, um diretório de tiles que o Valhalla de linha de comando usa para calcular a mesma rota que o servidor.

**Fase 4 – Rotas e navegação no dispositivo (o diferencial)**
SDK Android e iOS: MapLibre Native + valhalla-mobile + Ferrostar + bindings uniffi do núcleo. Antes de cada rota, o SDK garante os pacotes do corredor; se não der, usa `/v1/route` de forma transparente (`computed_on`). Prefetch pelo GPS (anel parado, cone em movimento, corredor com rota ativa) e políticas de Wi-Fi e bateria. App de exemplo em cada plataforma com o **painel de chamadas** (aparelho × CDN × servidor).
*Aceite:* em modo avião, com o Paraná baixado: rota Curitiba → Ponta Grossa calculada no aparelho, navegação curva a curva e recálculo ao sair da rota funcionando; metas da seção 7.5; diferença para o servidor ≤ 1% em 95% dos casos de teste; **zero chamadas ao servidor** durante a navegação.

**Fase 5 – Mapa local-first**
Seção TILES nos pacotes, pacote mundo, protocolo de tiles locais no MapLibre (web e mobile; decidir o mecanismo do mobile pela documentação atual) e estilos claro e escuro com rótulos no idioma do aparelho. SDK web com o núcleo em WASM e armazenamento em OPFS (rotas na web continuam vindo do servidor).
*Aceite:* depois de carregar Curitiba uma vez, navegar pela cidade gera 0 requisições de tiles; em modo avião o mapa continua funcionando.

**Fase 6 – Endereços do Brasil (todas as camadas), malha rural, busca local e global**
Todas as fontes da seção 6.5: CNEFE, Base de Faces, CNPJ, OSM, Querido Diário, cadastros municipais das capitais, GeoNames e Overture (se agregar algo ao Brasil), malha rural (Microsoft Road Detections, BC250, DNIT/DERs, CAR após validação jurídica) e Plus Codes. Regras de mescla e confiança (6.5.5), interpolação de números, relatório de lacunas por município, confirmações e reportes dos apps (6.5.6). Seção GEO começando pelo PR e depois todo o Brasil, normalizador BR, busca e reverso locais (endereço da posição GPS sem rede) e `/v1/search` no servidor com o campo `cell`.
*Aceite:* 50 endereços reais do PR (capital, cidades médias, **5 cidades com menos de 10 mil habitantes** e **10 endereços rurais**) com pelo menos 90% a menos de 100 m, buscados localmente; todo município do PR com nomes de ruas na base; busca por CEP funcionando com a base aberta; relatório de lacunas rurais gerado para o PR; reverso local com p95 < 20 ms; buscar "Lisboa" a partir de Curitiba faz 1 chamada e baixa os pacotes certos.

**Fase 7 – Atualização por diferença**
Patches no build, aplicação no núcleo, checagem diária e atualização em segundo plano, incluindo o pacote de rotas de longa distância.
*Aceite:* numa atualização típica, os bytes baixados por um cliente com a cidade em cache são menos de 10% do tamanho dos pacotes completos (medido e documentado).

**Fase 8 – Flutter, React Native e testes de campo**
Wrappers Flutter e React Native sobre os SDKs nativos. Teste de campo documentado: um dia de uso real em carro (bateria, dados móveis, tempo de rota, recálculos, chamadas evitadas).

**Fase 9 – Expansão: América do Sul e depois o mundo, e lançamento**
Ativar os perfis `america-do-sul` e `planeta`, acrescentar ao acervo o OSM do planeta, Overture e OpenAddresses mundiais e as bases oficiais de outros países conforme a demanda (seção 6.3). Fatiar o planeta inteiro, gerar os grafos do Valhalla por continente, medir armazenamento, custos e tempos, fazer testes de carga e publicar o projeto aberto, com site, demo e uma comparação honesta de custos e de chamadas por sessão.

**Futuro**
Trânsito colaborativo opcional e anonimizado, mapas indoor, renderização via WebGPU (quando o MapLibre suportar ou com um renderizador próprio, se fizer sentido), normalizadores de outros países e relatório de lacunas do OSM para a comunidade.

---

## 12. Padrões de código e qualidade

- **Rust:** `clippy` sem avisos, `cargo fmt`, sem `unsafe` fora dos bindings e testes de propriedade para a quadtree e o formato de pacote.
- **Go:** `gofmt`, `staticcheck` e a biblioteca padrão sempre que possível.
- **TypeScript:** modo estrito e bundle mínimo.
- Cada fonte de dados, armazenamento e motor fica atrás de uma interface.
- A especificação do formato e do protocolo é a fonte da verdade. Mudanças nelas exigem versionamento e testes de compatibilidade.
- **Telemetria:** nunca registrar coordenadas, texto de busca ou identificadores pessoais.
- Documentação e mensagens em português, e os SDKs também com documentação em inglês, por ser um produto mundial.

---

## 13. Licenças e atribuição

- **Código:** MIT ou Apache-2.0.
- **OSM:** ODbL. Exibir **"© OpenStreetMap contributors"** em todo mapa (no estilo e no SDK). Os pacotes são uma base derivada distribuída publicamente e, portanto, seguem a ODbL. Documentar isso no README.
- **Protomaps Basemaps:** respeitar a licença do build e dos estilos e creditar conforme exigido.
- **Endereços:** IBGE (CNEFE), OpenAddresses e Overture. Verificar a licença de cada fonte antes de incluí-la e listar todas em `META` e no `/v1/health`.

---

## 14. Registro de decisões

| Data | Decisão | Motivo |
|---|---|---|
| 2026-10-28 | Código licenciado sob Apache-2.0 | Escolha do responsável pelo projeto para a Fase 0 |
| 2026-10-28 | Escopo mundial, **implementação começando pelo Brasil** | Produto global, mas entregar primeiro onde estão os apps |
| 2026-10-28 | Fontes nunca consultadas ao vivo: acervo próprio versionado | Continuar operando se qualquer fonte parar |
| 2026-10-28 | Acervo no B2, pacotes no R2, cópia na Storage Box, VPS só serve | Menor custo e nenhum ponto único de falha |
| 2026-10-28 | Endereços em camadas com prioridade oficial > agregadores > OSM | Máxima precisão onde houver base oficial |
| 2026-10-28 | Brasil: CNEFE + Base de Faces + CNPJ + OSM + diários oficiais + cadastros municipais + confirmações dos apps | Cobrir todos os municípios, inclusive os pequenos, e manter nomes e números atualizados |
| 2026-10-28 | Estradas rurais: OSM + detecção por IA (Microsoft) + BC250 + DNIT/DERs, com trechos não confirmados penalizados | Roteamento rural sem confiar cegamente em detecção automática |
| 2026-10-28 | e-DNE opcional e só no servidor | Respeitar a licença dos Correios |
| 2026-10-28 | Nome comercial: OrbeMaps | |
| 2026-10-28 | Arquitetura local-first com pacotes por célula | Mínimo de chamadas, offline e privacidade |
| 2026-10-28 | Pacotes imutáveis endereçados por hash + manifestos hierárquicos | Cache eterno e publicação incremental |
| 2026-10-28 | Patches binários entre versões | Atualizações baratas para o cliente |
| 2026-10-28 | Núcleo único em Rust (WASM + nativo) | Uma implementação para web e mobile |
| 2026-10-28 | MapLibre como renderizador | Maduro e aberto. A inovação está em dados, protocolo e armazenamento |
| 2026-10-28 | Armazenamento de objetos sem egress (R2 como candidato) | Custo dominado por armazenamento, não por tráfego |
| 2026-10-28 | Pacotes públicos | Os dados já são abertos, e isso maximiza o cache |
| 2026-10-28 | **Rotas são a prioridade nº 1** (Fases 1 a 4) | É o que as aplicações mais precisam |
| 2026-10-28 | Valhalla no servidor e no aparelho (valhalla-mobile), na mesma versão | Rotas idênticas nos dois lados, um só formato de grafo e nada de roteador escrito do zero |
| 2026-10-28 | Níveis hierárquicos do Valhalla mapeados para os pacotes | Rotas longas no aparelho sem baixar o detalhe de todo o caminho |
| 2026-10-28 | Ferrostar para navegação curva a curva | Aberto (BSD), núcleo em Rust, UI nativa e aceita roteamento offline |
| 2026-10-28 | VROOM para otimização de entregas no servidor | Aberto e integrado ao Valhalla |

---

## 15. Riscos conhecidos

| Risco | Mitigação |
|---|---|
| Limites de armazenamento do navegador (principalmente Safari/iOS) | `storage.persist()`, orçamento conservador, recomendar o SDK nativo para uso offline pesado |
| Primeiro download grande em redes ruins | Pacote mundo leve, seções separadas (TILES antes de GEO) e política de só Wi-Fi |
| Bateria com GPS ativo | Frequência adaptativa e prefetch apenas em movimento |
| Tamanho dos índices de endereços mundiais | Começar pelos países prioritários e manter o índice global só de nomes |
| Fork do valhalla-mobile atrasado em relação ao Valhalla oficial | Fixar a mesma versão no servidor e no build; contribuir com o projeto se precisar atualizar |
| Tamanho dos binários do Valhalla no app | Medir na Fase 4; usar splits por ABI no Android |
| Rota que sai das regiões baixadas sem rede | Pacote de longa distância por país, prefetch do corredor e fallback para o servidor quando houver rede |
| Mudança de preço do armazenamento | Interface S3-compatível e possibilidade de trocar de provedor |
| CEPs e ruas novos depois de 2022 | CNPJ mensal, diários oficiais, OSM, e-DNE opcional e confirmações dos apps |
| Fontes sem licença clara (CAR, alguns cadastros municipais) | Validação jurídica antes do uso; manter fora dos pacotes até lá |
| Estradas rurais detectadas por IA que não existem ou estão intransitáveis | Marcação `origem=deteccao`, custo maior no roteamento e reportes dos apps |

---

## 16. Como usar este documento no Claude Code

1. Salvar em `docs/ORBEMAPS-PROJETO.md`.
2. Criar `CLAUDE.md` na raiz: *"Leia docs/ORBEMAPS-PROJETO.md antes de qualquer tarefa. Siga as fases da seção 11 na ordem. Respeite as regras da seção 1.2."*
3. Pedir uma fase de cada vez: *"Implemente a Fase 0 conforme o documento."*
4. Registrar toda mudança de decisão na seção 14.
