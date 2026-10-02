# NEXUS Motor V2 (experimental)

Motor independente para pesquisa e validação. Não está ligado ao fluxo de sinais de produção.

## Arquitetura
1. Classificação de regime: tendência, range, alta/baixa volatilidade.
2. Price action e estrutura: breakout, sequência direcional, rejeição/pavios.
3. Confirmação quantitativa: EMA 9/21, RSI, ATR e momentum.
4. Multi-timeframe: confirmação por contextos superiores quando fornecidos.
5. Cripto: especialista separado para símbolos cripto.
6. Score heurístico: composição ponderada de evidências, sem interpretação como probabilidade de WIN.
7. Zona de abstinência: padrão minScore=0.80; sinal fraco não é emitido.
8. Ensemble: Trend, Reversal, Breakout, Range e Crypto; mínimo de 3 votos concordantes.
9. Validação: backtest e walk-forward, mantendo DRAW separado de WIN/LOSS.

## Pesquisa OTC com G1 (2026-09)
A meta atual é 85% de ciclos vencedores, contando DRAW no denominador e nunca como WIN. No máximo um G1. A pesquisa genérica M1 compara expirações de 1, 2 e 3 minutos; as regras específicas de reversão por duas cores permanecem fixas em 1 minuto. M5 compara 5, 10 e 15 minutos. O serviço experimental coleta M1 e M5, registra pontualidade/gaps da amostra prospectiva e mantém o seletor somente em sombra. O branch e o serviço motor-v2-iq-paper são experimentais, separados da produção.

O serviço coleta páginas históricas em série e reutiliza a sessão autenticada no LIVE/PAPER. A API `/api/research` mostra os candidatos, o hash dos candles, perdas, empates, baseline, três janelas OOS cronológicas e o status do holdout. A tela `/research` resume esses dados. Erros e lacunas da coleta são registrados; candles ausentes nunca criam DRAW.

As regras experimentais também testam rejeição em suporte/resistência com pavio, RSI e movimento prévio contrário, além de rejeição com expansão limitada. Esses filtros usam apenas candles já fechados; suas combinações são escolhidas no treino. Reaproveitar os candles dos testes anteriores serve para comparar regras e não constitui uma nova validação independente.

Os exemplos de compra perto do fundo e venda perto do topo da imagem EUR/AUD OTC são pesquisados em dois formatos locais. `swing_rejection` exige rejeição no extremo de um intervalo anterior e movimento contrário prévio; `swing_turn_confirm` espera o candle seguinte ao extremo fechar na direção da reversão. Ambas entram somente depois da confirmação conhecida no momento, em M1 ou M5, e comparam parâmetros escolhidos apenas no treino. O experimento M15 anterior foi pausado.

A pesquisa agrega os resultados WIN/LOSS do treino por horário de São Paulo, expansão do candle e sequência de fechamentos em `trainProfile`. Uma nova coleta histórica pode reunir mais candles M5/M1, mas os intervalos que se sobrepõem aos experimentos anteriores continuam exploratórios. A confirmação final deve usar candles posteriores aos já inspecionados.

Cada combinação de ativo, timeframe, expiração e estratégia seleciona parâmetros somente nos primeiros 50% dos candles. Os 30% seguintes são divididos em três janelas de validação. São necessários pelo menos 500 sinais OOS, 75 em cada janela, assertividade e limite inferior Wilson 95% de pelo menos 85% no agregado e pelo menos 80% observado em cada janela. O bloco final de 20% permanece fechado automaticamente. A replicação final exige configuração previamente congelada, dados futuros independentes, pelo menos 150 sinais, 85% observado e limite inferior 85%. A validação evita ciclos simultâneos no mesmo ativo. Mesmo quando essa etapa passa, a configuração precisa de uma replicação futura independente antes de qualquer alegação de robustez ou integração.

85% é objetivo experimental, não garantia. Resultados anteriores obtidos ao examinar várias estratégias e janelas não constituem uma confirmação independente.

## Seletor de estratégias por cenário (v1)

`scenario_selector` é uma experiência de seleção, separada do ensemble legado. Lê os últimos 30 candles fechados para distinguir tendência de alta, tendência de baixa, lateralização e transição. Expansão de range >=2 ou alta volatilidade bloqueia entradas. As regras de classificação foram declaradas antes da validação e não são recalibradas pelo resultado OOS.

- Tendência: considera `momentum_confirm`, `structure_pa` e `repeat_streak`.
- Lateralização: considera `range_rejection`, `range_support_reversal` e `swing_rejection`.
- Transição: considera `swing_turn_confirm` e `swing_rejection`.

Os primeiros 60% do bloco de TREINO ajustam apenas uma configuração por especialista, com mínimo de 80 ciclos. Os 40% restantes do TREINO formam duas janelas internas para escolher no máximo um especialista por cenário: mínimo de 80 ciclos no agregado, 25 por janela, taxa observada >=85%, limite inferior Wilson 95% >=75% e pelo menos 80% observado em ambas as janelas. Esses números são filtros de treino e não uma comprovação de assertividade. Se nenhum especialista passa, o cenário fica em abstinência. Se o escolhido não dispara, o sistema não recorre ao segundo colocado.

O mapa fica congelado antes das três janelas OOS externas. Cada estudo mantém ativo, timeframe e expiração separados. São comparados o seletor, o melhor especialista fixo escolhido no primeiro trecho de treino e a votação dos mesmos especialistas. Os três usam abertura do próximo candle em ambas as pernas, sem sobreposição, DRAW no denominador e empate no G1 após perda como LOSS final. Os resultados incluem atribuição por cenário e estratégia, janelas, confiança, motivos de abstinência, queda treino/OOS e quantidade de configurações tentadas.

Além dos requisitos gerais OOS, cada cenário usado precisa de pelo menos 100 ciclos e >=85% observado; o agregado não pode ficar abaixo dos baselines, nem cair mais de 8 pontos percentuais em relação à seleção interna. Intervalos Wilson não corrigem toda dependência temporal nem a multiplicidade das pesquisas; a confirmação com dados novos continua obrigatória. Reexecutar a mesma base não cria independência.

O serviço carrega os mapas no modo `SHADOW_RESEARCH_ONLY` e registra `strategy_selection` com cenário, estratégia ou motivo da abstinência. Esses eventos não executam entradas nem calculam resultados sobre o holdout. O histórico OHLC supõe preenchimento na abertura e não comprova a execução com atraso real. O fluxo paper legado segue separado e não serve como validação de execução do seletor. Novos dados só podem ser usados numa avaliação final com modelo previamente congelado.

Testes: `node test-scenario-selector.cjs` e `node test-research.cjs`. As séries artificiais desses testes verificam o programa e não medem desempenho de mercado.

## Recuperação da coleta experimental

As tarefas de candles permanecem ativas após timeout ou perda do websocket. Uma única reconexão compartilhada atende todos os ativos, com espera progressiva e cooldown de 30 minutos a 2 horas em HTTP 429. Um timeout histórico não encerra mais a sessão usada pela coleta ao vivo. Candles entregues mais de 15 segundos após o fechamento ficam marcados como recuperados e não autorizam novas entradas retroativas.

Os testes `node test-live-recovery.cjs` e `python3 -m unittest discover -s iq-option-python -p 'test_resilient_session.py'` cobrem sessão compartilhada, concorrência, cooldown e isolamento do seletor. O filtro EMA5/SMA20 usa as inclinações das médias calculadas no candle fechado; o campo antigo `quant.emaSlope` não existia e impedia sinais desse filtro.

## Uso
engine.analyze({ symbol, timeframe, candles, higherTimeframes }) retorna CALL, PUT ou ABSTAIN, score, regime, votos e features.

backtest.backtest(...) mede accuracy e cobertura. backtest.walkForward(...) mede estabilidade entre janelas temporais.


## Pipeline de dados (fase atual)
O V2 agora possui CandleFeedAdapter, MotorV2Collector e DatasetStore. O adaptador exige OHLC com timestamp e identifica source/market/symbol/timeframe. O dataset é separado por mercado, timeframe e ativo e deduplica timestamps na leitura.

Nenhum feed OTC foi inventado: o repositório de produção não contém uma fonte histórica OHLC/OTC reutilizável. A implementação concreta do feed deve ser conectada ao adapter somente quando houver uma fonte autorizada e verificável.

## Validador legado (sem G1)
O antigo validateDataset exige, por padrão:
- >= 500 decisões WIN/LOSS;
- accuracy observada >= 80%;
- limite inferior do intervalo de Wilson de 95% >= 80%;
- todos os folds walk-forward >= 80%.

Esse validador legado não qualifica candidatos OTC com G1. Para a pesquisa atual, valem os critérios de 85% descritos acima.
