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

## Regra de validação
80% é meta experimental, não garantia. O V2 só deve ser considerado para integração após volume amostral suficiente, desempenho out-of-sample/walk-forward e paper trading. Não ajustar o teste para fabricar 80%.

## Uso
engine.analyze({ symbol, timeframe, candles, higherTimeframes }) retorna CALL, PUT ou ABSTAIN, score, regime, votos e features.

backtest.backtest(...) mede accuracy e cobertura. backtest.walkForward(...) mede estabilidade entre janelas temporais.


## Pipeline de dados (fase atual)
O V2 agora possui CandleFeedAdapter, MotorV2Collector e DatasetStore. O adaptador exige OHLC com timestamp e identifica source/market/symbol/timeframe. O dataset é separado por mercado, timeframe e ativo e deduplica timestamps na leitura.

Nenhum feed OTC foi inventado: o repositório de produção não contém uma fonte histórica OHLC/OTC reutilizável. A implementação concreta do feed deve ser conectada ao adapter somente quando houver uma fonte autorizada e verificável.

## Critério experimental de qualificação
validateDataset exige, por padrão:
- >= 500 decisões WIN/LOSS;
- accuracy observada >= 80%;
- limite inferior do intervalo de Wilson de 95% >= 80%;
- todos os folds walk-forward >= 80%.

Falhar em qualquer item => qualified=false. DRAW permanece separado e ABSTAIN é contabilizado na cobertura.
