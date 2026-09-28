# NEXUS Motor V2 (experimental)

Motor independente para pesquisa e validação. Não está ligado ao fluxo de sinais de produção.

## Arquitetura
1. Classificação de regime: tendência, range, alta/baixa volatilidade.
2. Price action e estrutura: breakout, sequência direcional, rejeição/pavios.
3. Confirmação quantitativa: EMA 9/21, RSI, ATR e momentum.
4. Multi-timeframe: confirmação por contextos superiores quando fornecidos.
5. Cripto: especialista separado para símbolos cripto.
6. Score probabilístico: composição ponderada de evidências.
7. Zona de abstinência: padrão minScore=0.80; sinal fraco não é emitido.
8. Ensemble: Trend, Reversal, Breakout, Range e Crypto; mínimo de 3 votos concordantes.
9. Validação: backtest e walk-forward, mantendo DRAW separado de WIN/LOSS.

## Pesquisa OTC com G1 (2026-09)
A meta atual é 85% de ciclos vencedores, contando DRAW no denominador e nunca como WIN. No máximo um G1. M1 compara expirações de 1, 2 e 3 minutos; M5 compara 5, 10 e 15 minutos. O branch e o serviço motor-v2-iq-paper são experimentais, separados da produção.

O serviço coleta páginas históricas em série e encerra a sessão histórica antes de abrir a sessão LIVE/PAPER. A API `/api/research` mostra os candidatos, o hash dos candles, perdas, empates, baseline, três janelas OOS cronológicas e o status do holdout. A tela `/research` resume esses dados. Erros e lacunas da coleta são registrados; candles ausentes nunca criam DRAW.

As regras experimentais também testam rejeição em suporte/resistência com pavio, RSI e movimento prévio contrário, além de rejeição com expansão limitada. Esses filtros usam apenas candles já fechados; suas combinações são escolhidas no treino. Reaproveitar os candles dos testes anteriores serve para comparar regras e não constitui uma nova validação independente.

O experimento M15 constrói cada candle M15 a partir de 15 candles M1 ou 3 candles M5 consecutivos do mesmo ativo. Um topo/fundo exige dois candles M15 anteriores e dois posteriores já encerrados. A estratégia `m15_swing_reversal` testa rejeição junto ao nível confirmado; `range_support_m15` também exige a reversão no suporte/resistência local. O M15 é contexto para sinais M1/M5, não um novo timeframe de entrada. Zonas recentes, tolerância de distância em ATR M15, pavio, RSI e retorno do preço ao nível são escolhidos somente no treino; estratégias sem 100 sinais de treino não avançam. Candles de grupos incompletos e intervalos com lacunas não são usados para os níveis M15.

A pesquisa agrega os resultados WIN/LOSS do treino por horário de São Paulo, expansão do candle e sequência de fechamentos em `trainProfile`. Uma nova coleta histórica pode reunir mais candles M5/M1, mas os intervalos que se sobrepõem aos experimentos anteriores continuam exploratórios. A confirmação final deve usar candles posteriores aos já inspecionados.

Cada combinação de ativo, timeframe, expiração e estratégia seleciona parâmetros somente nos primeiros 50% dos candles. Os 30% seguintes são divididos em três janelas de validação. São necessários pelo menos 500 sinais OOS, 75 em cada janela, assertividade e limite inferior Wilson 95% de pelo menos 85% no agregado e pelo menos 80% observado em cada janela. O bloco final de 20% só é aberto quando esses critérios são cumpridos, exigindo pelo menos 150 sinais, 85% observado e limite inferior 85%. A validação evita ciclos simultâneos no mesmo ativo. Mesmo quando essa etapa passa, a configuração precisa de uma replicação futura independente antes de qualquer alegação de robustez ou integração.

85% é objetivo experimental, não garantia. Resultados anteriores obtidos ao examinar várias estratégias e janelas não constituem uma confirmação independente.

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
