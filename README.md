# OrbeMaps

OrbeMaps é uma plataforma aberta de mapas local-first, com foco inicial em rotas no Brasil e arquitetura preparada para outras regiões. O objetivo é permitir que mapas, buscas e navegação funcionem no dispositivo com poucas chamadas à rede.

O projeto está na **Fase 0**: o gateway oferece um endpoint de saúde. Rotas, pacotes geográficos, mapas e SDKs funcionais ainda fazem parte das próximas fases; consulte o [documento do projeto](docs/ORBEMAPS-PROJETO.md) para o escopo e os critérios de aceite.

## Executar o gateway

Com Docker e Docker Compose instalados, execute na raiz do repositório:

```sh
docker compose -f server/docker-compose.yml up --build
```

Consulte `http://localhost:8080/v1/health`. Para interromper, use Ctrl+C e execute `docker compose -f server/docker-compose.yml down`.

## Princípios

- Rotas são a prioridade; a implementação seguirá as fases previstas na especificação.
- O SDK não envia a posição GPS ao servidor, salvo a confirmação opcional de endereço descrita na especificação, mediante consentimento explícito.
- Fontes, motores e armazenamento devem ter interfaces substituíveis. Dados, idioma, país e região são configuráveis.
- Dados brutos, pacotes, segredos e credenciais não pertencem ao repositório.

## Licenças e dados

O código está sob a [Apache License 2.0](LICENSE). Dados e conteúdo de terceiros mantêm suas próprias licenças. Dados e bases derivadas do OpenStreetMap distribuídos pelo projeto estão sujeitos à ODbL; mapas que os utilizarem devem exibir **© OpenStreetMap contributors**. As licenças e atribuições das demais fontes serão verificadas antes de sua inclusão.

Veja [como contribuir](CONTRIBUTING.md), o [código de conduta](CODE_OF_CONDUCT.md) e a [política de segurança](SECURITY.md).
