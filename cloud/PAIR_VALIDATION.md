# Validação prospectiva dos pares

Novas entradas diretas podem sair pelos filtros técnicos e de disponibilidade existentes enquanto a evidência própria por ativo, M1/M5 e REGULAR/OTC é coletada em paralelo. Não é necessário esperar 80 observações para emitir sinais. A direção simulada é a mesma direção invertida que seria publicada. O M5 não reduz seus filtros após um período sem sinais.

A inicialização permite sinais técnicos, sem apresentá-los como estatisticamente qualificados. Histórico antigo de operações, Gale e três vitórias de quarentena não qualificam pares. Três perdas diretas consecutivas ou taxa abaixo de 70% nas últimas 20 observações bloqueiam o par, inclusive durante a coleta. Sequências já publicadas continuam sendo reconciliadas normalmente.

## Política v3 de qualificação (coleta em paralelo)

- 80 observações prospectivas concluídas nos últimos sete dias, cobrindo pelo menos 24 horas. Espaçamento mínimo de 20 minutos por par para reduzir observações adjacentes; isso não prova independência estatística.
- Primeiras 40 e últimas 40 observações precisam, separadamente, de pelo menos 70% de vitórias diretas. As últimas 20 também precisam de 70%.
- Limite inferior Wilson de 95% nas últimas 40 acima da taxa de equilíbrio do payout atual; saldo simulado positivo em ambos os blocos usando os payouts registrados. Wilson é um filtro conservador, não uma probabilidade garantida: dependência temporal, seleção entre vários pares e mudanças de mercado limitam sua interpretação.
- Três perdas diretas consecutivas ou desempenho recente fraco bloqueiam o par. Evidência vencida ou amostra insuficiente permitem análise técnica, mas não o selo de qualificação. Resultados faltantes na janela completa continuam impedindo a aprovação de entrada.
- Empate não conta como vitória. Resultado pendente há mais de 30 segundos após o fechamento suspende a aprovação; sem preços confirmados após uma hora, fica UNKNOWN e bloqueia a janela até sair dela.

As previsões são registradas antes da entrada e resolvidas apenas pelos candles exatos confirmados de referência e fechamento. Não há replay retrospectivo para preencher a amostra. A coleta continua durante quarentenas e sequências ativas, sem publicar sinais ou enviar ordens. Amostras são conservadas em `/app/data/pair-validation.json`, com gravação atômica. Falha na gravação retira a qualificação e gera aviso; não paralisa todos os sinais técnicos nem remove bloqueios de desempenho já observados em memória. Uma mudança de versão da estratégia invalida a evidência anterior.

Com espaçamento de 20 minutos, 80 amostras exigem no mínimo cerca de 27 horas, podendo levar muito mais quando poucos setups passam nos filtros. Esse prazo refere-se somente à qualificação estatística, não à liberação inicial de sinais técnicos. Não existe prazo para um par se qualificar, e alguns podem nunca passar. O relatório de cada candidato fica em `latestScan.pairValidation`; `/health` mostra versão, política e contagem de amostras por perfil. Cada operação nova registra o relatório de qualificação em `direct.qualityAudit.pairValidation`.

Esses resultados usam o feed de candles do motor, não comprovantes de execução da Safirion ou de outra corretora. Não medem diferenças de cotação, latência, slippage ou payout executado. Os testes automatizados verificam as travas e o cálculo com dados sintéticos; não demonstram rentabilidade nem aumento de assertividade real. O corte cronológico é uma verificação prospectiva móvel, não um backtest independente de todo o processo de seleção.

## Verificação

```
node --check cloud/server.js
node cloud/test-pair-validation.cjs
node cloud/test-repair.cjs
```

## Cadência M1 por qualidade

O scanner reavalia cada minuto e agenda a entrada para a próxima vela M1 quando os filtros passam. Mantém pelo menos três minutos entre entradas diretas efetivamente publicadas, mas não fica preso a minutos múltiplos de três. Uma rejeição não reserva o próximo horário: se o minuto seis não passar e o minuto sete passar, o sinal pode ser para o minuto sete. Nenhuma sequência nova se sobrepõe a DIRECT/G1/G2 em andamento. M5 preserva seu ciclo nativo. A coleta prospectiva acompanha as novas fronteiras elegíveis, mantendo seu espaçamento por par.

## Quarentena por perdas diretas publicadas

Ao terminar uma sequência recuperada em G1/G2, o motor também verifica a entrada direta: três perdas diretas consecutivas ou três perdas entre as últimas cinco entradas do mesmo par/perfil, nas últimas seis horas, colocam esse par em quarentena. WIN no Gale não vira WIN direto. DRAW quebra a sequência de perdas, e duplicatas, resultados pendentes e outros perfis não entram na contagem. A sequência corrente termina normalmente e seus resultados não são alterados. Mantêm-se os critérios de retorno existentes: M1 exige três WINs diretos virtuais consecutivos; M5 espera 45 minutos, além dos demais filtros. Não há espera por 80 amostras nem pausa global. Esta é uma política reativa de contenção, não evidência de aumento de assertividade, e usa resultados dos sinais no feed do motor, não comprovantes de operações na corretora.

## Profile protection after full LOSS

Finalized full LOSS activates a profile-wide guard, including other pairs: M1 for 30 minutes and M5 for 90 minutes. A later WIN_DIRECT releases it; WIN_G1/G2 do not. The next candidate needs two contiguous confirmed candles fully formed after the loss confirmation, fresh valid regime/volatility, and original setup score +4 and edge +8 above the existing profile floor. Missing candles cannot be replaced by elapsed time. Selection and central start/queue paths enforce it. Existing sequences continue unchanged; other timeframe/market profiles are independent. State is derived from persisted finalized history (clearing that history removes this evidence). These are conservative admission rules, not demonstrated profitability or win probabilities; the existing inverse execution direction is unchanged.

## M1 admission revision — 2026-10-15

Supersedes the M1 70%-of-last-20 admission veto and post-LOSS score increments above. M5 is unchanged. The 70% target remains a qualification claim, not a prerequisite for technical M1 signals. M1 blocks recent clear underperformance when the Wilson upper 95% bound on at least 20 non-draw observations is below the current payout break-even rate; three consecutive losses and missing/unresolved full-validation evidence still block. These bounds are heuristics, not guarantees of independence or future outcomes.

Among technically eligible M1 pairs, rank the most recent 20 settled paper observations within 24 hours by (direct wins + 10)/(samples + 20), using neutral 0.5 without 20 observations. DRAW is not a win; pending, unknown, future and stale outcomes cannot improve rank. Ties retain the technical sorter. Qualification remains separate; score and this rank are not predicted win probabilities. Published results and Gale recoveries are not substituted for independent paper direct outcomes. Existing quarantine, market availability, spacing and no-overlap checks remain.

Post-LOSS M1 still requires two new confirmed full candles but uses its normal strict score/edge floor. M5 retains +4/+8. This removes an unsupported stricter-original-score proxy in an inverse strategy. No claim of accuracy improvement is established by unit tests. Assess prospective first-entry rate, full-loss rate, sample count and net results separately after rollout.
