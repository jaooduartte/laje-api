# Reabrir uma partida encerrada ao vivo

## Estado da correção

Correção implementada localmente no frontend e na API AWS do LAJE. Nenhum commit, PR, merge, deploy, migration ou escrita em banco remoto foi feito. A validação manual no navegador local ainda depende de a pessoa usuária iniciar o frontend e a API.

## Diagnóstico

O modal de edição consultava os horários editáveis mesmo quando a partida já estava encerrada. A operação `editable-schedule-slots` serve para reagendar partidas e rejeita partidas fora do estado agendado; essa consulta podia produzir conflito ao tentar apenas mudar o estado para ao vivo.

No ambiente AWS, a transição também precisa passar pela laje-api. A interface agora usa `POST /api/v1/matches/{matchId}/return-to-live` para uma partida `FINISHED`, sem salvar por Supabase. A nova rota mantém placar e sets, limpa os campos de encerramento e de decisão que deixam de valer, remove a revisão da súmula e recalcula a classificação. Para jogos eliminatórios, também limpa o vencedor da chave. A API rejeita a reabertura se o resultado já tiver alimentado uma partida seguinte ou se a fase eliminatória já tiver sido gerada a partir de uma partida de grupos.

O endpoint continua sujeito à regra de capacidade de quadras para partidas ao vivo. Se o gatilho PostgreSQL recusar a reabertura porque todas as quadras compatíveis estão ocupadas, a API responde `409 MATCH_COURT_CAPACITY_CONFLICT` com mensagem clara. Esse limite não é ignorado.

## Cenário observado para reproduzir

Fonte: telas da Copa Laje de Verão 2027 no ambiente acadêmico `laje-tcc` e histórico consultado durante a investigação em 10/12/2026. Horários abaixo são UTC, salvo indicação em contrário.

| Dado                                       | Valor observado                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Campeonato e temporada                     | Copa Laje de Verão, 2027                                                                                       |
| Modalidade                                 | Beach Soccer                                                                                                   |
| Chave feminina                             | 2 grupos, 1 classificada por grupo, 2 vagas e final projetada de 2 equipes                                     |
| Partida final feminina                     | AAAMU 0 × 2 AGUA, jogo 5, prevista para 10:00, fila de 12/12, Teste de local, Quadra 1                         |
| Criação da partida feminina                | 2026-12-10 14:41:27.327314Z                                                                                    |
| Início real da final feminina              | 2026-12-10 14:41:42.682235Z                                                                                    |
| Encerramento da final feminina             | 2026-12-10 14:41:51.633895Z (11:41:51.633895 em America/Sao_Paulo)                                             |
| Estado final visto                         | FINISHED; súmula revisada; sets vazios; regra de resultado POINTS; sem desempate ou W.O.                       |
| Resultado da chave feminina                | Campeã não apareceu na premiação pública; o vencedor da partida estava ausente da chave                        |
| Final masculina de comparação              | AAASF 0 × 2 AGUA, jogo 6, prevista para 10:30, fila de 12/12, Teste de local, Quadra 1                         |
| Início real da final masculina             | 2026-12-10 14:42:33.508930Z                                                                                    |
| Encerramento da final masculina            | 2026-12-10 14:42:39.389719Z (11:42:39.389719 em America/Sao_Paulo)                                             |
| Estado da premiação masculina              | AGUA apareceu normalmente como campeã                                                                          |
| Partidas de grupos visíveis nas evidências | Feminino: AAASF 0 × 2 AGUA (Grupo B). Masculino: AAAMU 0 × 3 AAASF (W.O., Grupo A) e AFA 1 × 1 AGUA (Grupo B). |

O painel mostrava a data da fila como `12/12`; o ano 2026 foi registrado no histórico de investigação. A hora de salvar cada etapa da configuração original não foi preservada. Portanto, não se deve apresentar a configuração anterior como integralmente reconstruída. Também não foi possível recuperar todos os resultados da fase de grupos a partir das evidências disponíveis.

## Registro obrigatório na próxima simulação

Antes de limpar os novos dados de teste, registrar nesta tabela os horários observados na interface. Guardar horário local e UTC, pois a partida pode ter data agendada diferente do momento de jogo.

| Registro                                 | Data e hora local | Data e hora UTC | Detalhes                                                                                |
| ---------------------------------------- | ----------------- | --------------- | --------------------------------------------------------------------------------------- |
| Salvamento de cada etapa da configuração | Pendente          | Pendente        | Modalidade, naipe, divisão, equipes, grupos, regra, local, quadra, data e grade horária |
| Publicação da prévia/geração dos jogos   | Pendente          | Pendente        | Número de partidas e identificadores visíveis na interface                              |
| Início e envio de cada placar            | Pendente          | Pendente        | Jogo, placar/sets e momento do envio                                                    |
| Encerramento de cada partida             | Pendente          | Pendente        | Jogo, resultado confirmado e estado da súmula                                           |
| Tentativa de reabrir a final feminina    | Pendente          | Pendente        | Estado anterior, resultado da ação e mensagem exibida                                   |
| Premiação pública após encerrar          | Pendente          | Pendente        | Campeã mostrada e atualização da chave                                                  |

Na repetição, manter a configuração curta e registrar cada passo que for salvo. Usar placares sintéticos diferentes nas finais masculina e feminina. Confirmar na aba de súmula que a final a ser reaberta está revisada; a reabertura deve limpar essa revisão para exigir nova conferência ao encerrar de novo.

## Validação local já realizada

- API: 8 testes focados passaram, incluindo reabertura terminal, resultado dependente e recusa por capacidade; typecheck, lint e Prettier passaram. Cobertura unitária: 83,24% de linhas, 65,46% de branches e 81,26% de funções (mínimo de linhas: 75%).
- Frontend: 68 testes do arquivo `AdminMatches.scoreSheetReview.test.tsx` passaram. A suíte completa passou com 245 arquivos e 1.234 testes; cobertura: 53,62% de linhas (mínimo: 25%). O typecheck incremental foi aprovado sem novos diagnósticos; lint e Prettier passaram.
- Não foi executada análise Sonar local nem aberta PR. Ainda pendente: fluxo manual no navegador com frontend/API locais conectados ao RDS acadêmico AWS; verificação da premiação feminina e nova conferência da súmula.
