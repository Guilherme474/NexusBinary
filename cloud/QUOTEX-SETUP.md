# Quotex no NEXUS Cloud

O motor Quotex é separado do motor Atual/IQ e opera apenas com pares OTC. A ativação em produção depende de verificar uma sessão real, candles M1/M5 e resultados.

## Variáveis do serviço Cloud no Railway

| Variável | Uso |
| --- | --- |
| `QUOTEX_IDENTIFIER` | E-mail da conta Quotex. |
| `QUOTEX_PASSWORD` | Senha da conta Quotex. |
| `QUOTEX_ENABLED` | `1` para ligar o motor **após** a validação. Padrão: desligado. |
| `QUOTEX_ASSETS` | Opcional. Lista de pares OTC separada por vírgula. |
| `QUOTEX_SSID` | Opcional, legado. Não é necessário para login por e-mail/senha. |

Os pares padrão são `EURUSD_otc`, `USDJPY_otc`, `GBPJPY_otc` e `EURGBP_otc`. Acrescentar pares somente após confirmar disponibilidade na conta.

O feed só anuncia `READY` depois de uma cotação recente de um par selecionado. `WAITING_DATA` indica sessão autenticada ainda sem preço; `FEED_STALE` indica ausência de cotações e força reconexão. Desafio de segurança ou código adicional impede a autenticação automática e é informado em estado próprio. Não registrar credenciais, cookies ou sessão em logs ou no repositório.

O site/PWA correspondente está na branch `quotex-web-test`. O APK instalado que abre `file:///android_asset/index.html` precisa da atualização assinada 6.7.69 para acompanhar mudanças futuras do site.

## Validação real em 27/09/2026

O serviço de teste no Railway tentou autenticar com as variáveis da conta e recebeu `LOGIN_CHALLENGE` antes da criação de uma sessão. Nenhum candle M1/M5 foi entregue. Isso não indica senha errada: o teste não alcançou a etapa de confirmação de credenciais. O motor permanece desligado na produção; não publicar a opção Quotex como conectada até haver um caminho de autenticação aceito pela plataforma.
