# Etapa 8 — Reconciliação Sale(fatura) × Return(vendaspdv) do canal cd-atacado

Data da coleta: **2026-12-02**. Canal: **cd-atacado** (token DAPIC `cd-atacado`, lojas "TVB Site e
Atacado"/código `CD` e `ATACADO`). Esta é uma RECOLETA completa via API real — a leitura anterior
(Etapa 7, janela curta 2025-11-26 a 2026-11-12) teve seus arquivos de trabalho com `Cliente.Id`
apagados por política de PII, então os números deste documento são de uma rodada nova, não uma
continuação daquela.

## 0. Por que `dapicVendaId` nunca pode ser usado como chave de match

Pro canal cd-atacado, `Sale.dapicVendaId` vem do endpoint `/faturas` (`Fatura.Id`) e
`Return.dapicVendaId` vem do endpoint `/vendaspdv` (`VendaPdv.Id`) — **dois espaços de Id
diferentes** dentro da própria API do DAPIC, sem nenhuma relação entre si. Eles coincidem
numericamente só por acaso estatístico (confirmado na Etapa 7: 358 coincidências em 12.625 Sale ×
805 Return distintos, dentro de uma janela bem menor que esta). Qualquer lógica que tente casar
Sale×Return desse canal por `dapicVendaId` está, na prática, comparando dois números aleatórios.

O único identificador real compartilhado entre os dois lados é **`Cliente.Id`** — só disponível no
**detalhe** de cada registro (`/faturas/{id}` não precisa, porque a LISTAGEM `/faturas` já expõe
`IdCliente` direto; já `/vendaspdv/{id}` só tem o Cliente completo no detalhe, a listagem só traz o
nome em texto livre).

## 1. Critério exato: o que diferencia C1 de C2

Os dois tiers resolvidos automaticamente exigem, SEMPRE, as 4 condições abaixo batendo ao mesmo
tempo entre uma fatura (Sale) e uma devolução (Return):

1. **Mesmo `Cliente.Id`** entre a fatura e a devolução.
2. **Cronologia**: a data de fechamento da fatura é ANTES da data de fechamento da devolução.
3. **Produto/tamanho idênticos** (`IdGradeProduto` — que já embute referência+cor+tamanho no SKU do
   DAPIC). Tamanho incompatível nunca é candidato, mesmo que o valor bata exato por coincidência.
4. **Valor**: bate exato, OU a diferença é explicada EXATAMENTE pelo `ValorFrete` daquela linha da
   fatura.

A diferença entre C1 e C2 está inteiramente no critério 4:

- **C1** — o valor da devolução é IGUAL ao valor da fatura (sem precisar subtrair nada). Acontece
  quando a linha não teve frete cobrado (`ValorFrete = 0`), ou quando o canal de venda daquela
  fatura simplesmente não rateia frete por item.
- **C2** — o valor da devolução é MENOR que o valor da fatura, e a diferença bate exatamente com o
  `ValorFrete` daquela linha. **Regra de negócio**: frete nunca é devolvido ao cliente — quando ele
  devolve um produto que teve frete cobrado na compra, o reembolso é só do valor do produto, o
  frete fica retido. Por isso a devolução chega ao DAPIC com um valor consistentemente menor que a
  venda original, e a diferença é sempre o frete, nunca um desconto aleatório.

Sem considerar o frete, toda linha C2 pareceria "não bater" com nenhuma fatura — foi exatamente
esse o motivo de a reconciliação nunca ter existido antes (ver `faturamento-negativo-cd-atacado`,
investigação anterior): o sync comparava Sale×Return por `dapicVendaId` (que não significa nada
nesse canal) e a diferença de frete nem chegava a ser avaliada.

## 2. Classificação C3 e X (fora de escopo — só classificadas, não resolvidas)

- **C3** — existe MAIS de uma fatura candidata do mesmo cliente que bate nos critérios 1-2-3-4 pro
  mesmo item de devolução. Ambíguo de propósito: não dá pra saber qual das duas foi a fatura real
  sem um dado adicional que a API não expõe (ex: número do pedido/nota explícito na devolução).
- **X** — a MESMA linha de uma fatura foi reclamada como match por 2+ devoluções distintas, e a
  soma das quantidades reclamadas excede a quantidade vendida naquela linha (impossível devolver
  mais do que foi vendido) — conflito genuíno, não uma devolução parcial legítima.

## 3. Metodologia desta coleta

- Fetch bruto na API DAPIC (sem usar `DapicClient`/Prisma), replicando login+fetch+paginação
  conforme `src/lib/connectors/dapic.ts` como referência de leitura.
- Janela de busca ampla (`DataInicial=2015-01-01`) pra descobrir o corte real de histórico — ver
  seção 4.
- Otimização: buscou-se a listagem completa de `/faturas` (tem `IdCliente` de graça) e de
  `/vendaspdv` (filtrando só pedidos com linha `Tipo="Devolução"`). Detalhe (`/vendaspdv/{id}`) foi
  buscado para TODOS os 813 pedidos de devolução, pra resolver `Cliente.Id`. Produtos+detalhe de
  fatura (`/faturas/{id}/produtos` + `/faturas/{id}`) só foram buscados para o subconjunto de
  faturas CANDIDATAS: mesmo `Cliente.Id` de alguma devolução, fechada até 365 dias antes dela —
  1.061 de 12.648 faturas fechadas (8,4%), evitando ~11.600 chamadas de detalhe desnecessárias.
- Classificação rodada pelo módulo real `src/lib/reconciliacao/sale-return-cdatacado.ts` — os
  números abaixo saem exatamente da mesma lógica que vai pro repositório, não de uma reimplementação
  paralela só pro relatório.
- Janela de 365 dias pro critério "candidata" é uma escolha prática (HIPÓTESE, não um limite
  documentado pela DAPIC) — generosa o bastante pra cobrir qualquer prazo real de troca/devolução
  do negócio, mas finita pra não explodir o número de faturas buscadas por cliente.

### Shape real de `/vendaspdv/{id}` (achado nesta coleta)

O tipo `DapicVendaPdvDetalhe` já existente em `dapic.ts` não declara `Cliente` porque só captura os
campos que o código de produção já usa. O shape real confirmado:

```
GET /v1/vendaspdv/{id} ->
{
  ...,
  "Cliente": {
    "Id": <number>,       // <- usado como Cliente.Id nesta reconciliação
    "Nome": <string>,
    "NomeFantasia": <string|null>,
    "CpfCnpj": <string|null>,
    "Telefone": <string|null>,
    "Celular": <string|null>,
    "WhatsApp": <string|null>,
    "Email": <string|null>,
    "DataAniversario": <string|null>
  },
  "IdTabelaPrecos": <number|null>,
  "TabelaPrecos": <string|null>,
  ...
}
```

`Cliente.Id` está no MESMO espaço de Id de `/clientes` (bate 1:1 com `ClienteCadastro.dapicId`).

## 4. FATO vs HIPÓTESE

### FATO (confirmado nos dados coletados nesta rodada, 2026-12-02)

- Universo de faturas do canal cd-atacado (`/faturas`, `DataInicial=2015-01-01`): **13.426**
  registros totais; **12.648** com `Status="Fechado"` e `DataFechamento` preenchido (universo real
  de Sale a nível de fatura).
- **Corte real de histórico de faturas**: a data de fechamento mais antiga que a API devolveu foi
  **2025-09-19**, mesmo pedindo desde 2015-01-01 — ou seja, o histórico real de `/faturas` pro
  canal cd-atacado não vai além disso, não é uma restrição deste relatório.
- Universo de vendaspdv do canal cd-atacado: **961** registros totais; **813** pedidos "Fechada"
  com pelo menos 1 linha `Tipo="Devolução"`, totalizando **1.089 linhas de devolução**.
- **Corte real de histórico de devolução**: a devolução mais antiga encontrada foi **2025-11-24**.
- `Cliente.Id` foi resolvido com sucesso em **100% dos 813 pedidos de devolução** (nenhuma falha de
  detalhe nesta coleta).
- Das 12.648 faturas fechadas, **1.061 (8,4%)** eram candidatas (mesmo `Cliente.Id` de alguma
  devolução, até 365 dias antes dela) — só essas tiveram produtos+detalhe buscados, gerando
  **1.878 linhas de venda** candidatas.
- Classificação final das **1.089 linhas de devolução**:

  | Tier | Linhas | % do total | Valor agregado |
  |---|---|---|---|
  | **C1** (match exato) | 483 | 44,3% | R$ 131.081,48 |
  | **C2** (match via frete) | 469 | 43,1% | R$ 121.459,82 |
  | **C1+C2 confirmados** | **952** | **87,4%** | **R$ 252.541,30** |
  | **C3** (ambíguo) | 8 | 0,7% | R$ 1.824,20 |
  | **X** (conflito) | 16 (8 casos, 2 linhas cada) | 1,5% | R$ 4.579,50 |
  | Sem candidato (fora de escopo) | 113 | 10,4% | R$ 42.262,01 |

  Checagem: 952 + 8 + 16 + 113 = 1.089 ✓.
- 952 pares C1/C2 envolvem **663 clientes distintos**.

### HIPÓTESE (interpretação/suposição, não confirmada só pelos dados acima)

- As 113 linhas "sem candidato" (R$ 42.262,01) provavelmente não são, na maioria, erro de
  reconciliação — são prováveis casos de **troca registrada inteiramente dentro do próprio
  `vendaspdv`** (linha `Venda` + linha `Devolução` na MESMA ordem, sem fatura nenhuma envolvida,
  caso típico de troca presencial), devolução de uma compra anterior ao corte real de histórico de
  fatura (2025-09-19) mas ainda dentro da janela de devolução visível, ou nome/Id de cliente que
  mudou de cadastro entre a compra e a troca. Não investigado a fundo nesta rodada (fora do escopo
  pedido — só C1/C2 tinham que ser resolvidos automaticamente).
- A janela de 365 dias pra "fatura candidata" é uma escolha prática, não uma regra de negócio
  documentada — um caso real de troca/devolução feita mais de 1 ano após a compra ficaria fora do
  universo de candidatos e cairia em "sem candidato" (não em C3/X), subestimando levemente esse
  balde.
- Ver seção 6 para hipóteses específicas sobre os casos X.

## 5. Exemplos reais (anonimizados — `Cliente.Id` e nome NUNCA aparecem abaixo)

### C1 — match exato (sem subtrair frete)

| Cliente | Data fatura | Data devolução | Produto (cod/tam) | Valor fatura | Valor devolução | Frete |
|---|---|---|---|---|---|---|
| Cliente A | 2026-11-20 | 2026-12-01 | 2928 / 40 | R$ 178,20 | R$ 178,20 | R$ 0,00 |
| Cliente B | 2026-11-13 | 2026-12-01 | 2855 / 40 | R$ 207,90 | R$ 207,90 | R$ 0,00 |
| Cliente C | 2026-11-23 | 2026-11-30 | 2765 / 40 | R$ 207,90 | R$ 207,90 | R$ 0,00 |
| Cliente C (mesma fatura, 2ª linha) | 2026-11-23 | 2026-11-30 | 2917 / 38 | R$ 178,20 | R$ 178,20 | R$ 0,00 |
| Cliente C (mesma fatura, 3ª linha) | 2026-11-23 | 2026-11-30 | 3311 / 40 | R$ 293,60 | R$ 293,60 | R$ 0,00 |
| Cliente D | 2026-11-11 | 2026-11-30 | 2636 / 40 | R$ 178,20 | R$ 178,20 | R$ 0,00 |

(Cliente C ilustra uma devolução de 3 itens de um mesmo pedido — todas as 3 linhas bateram exato
contra a mesma fatura, sem ambiguidade.)

### C2 — match só bate subtraindo o frete

| Cliente | Data fatura | Data devolução | Produto (cod/tam) | Valor fatura | Frete | Valor devolução (fatura − frete) |
|---|---|---|---|---|---|---|
| Cliente E | 2026-11-11 | 2026-12-01 | 3484 / 42 | R$ 171,95 | R$ 8,60 | R$ 163,35 |
| Cliente F | 2026-11-19 | 2026-12-01 | 2257 / 38 | R$ 185,82 | R$ 7,62 | R$ 178,20 |
| Cliente G | 2026-11-16 | 2026-12-01 | 2118 / 44 | R$ 172,20 | R$ 12,00 | R$ 160,20 |
| Cliente H | 2026-11-17 | 2026-12-01 | 2873 / 40 | R$ 182,77 | R$ 4,57 | R$ 178,20 |
| Cliente I | 2026-11-10 | 2026-12-01 | 1165 / 46 | R$ 340,42 | R$ 10,12 | R$ 330,30 |

## 6. Todos os casos X (conflito de quantidade) — 8 casos

Em todos os 8 casos, uma fatura com 1 unidade vendida foi reclamada por 2 devoluções distintas de 1
unidade cada (soma 2 > vendido 1) — nenhum deles resolvido automaticamente.

| # | Data fatura | Produto (cod/tam) | Devolução 1 | Devolução 2 | Valor (cada devolução) |
|---|---|---|---|---|---|
| X1 | 2026-11-10 | 1606 / 42 | 2026-11-19 | 2026-11-19 (mesmo dia) | R$ 172,20 |
| X2 | 2026-01-08 | 1161 / 38 | 2026-05-13 | 2026-05-14 | R$ 367,00 |
| X3 | 2025-11-27 | 1164 / 44 | 2025-12-18 | 2026-01-06 | R$ 293,60 |
| X4 | 2025-11-27 (mesma fatura de X3) | 1209 / 44 | 2025-12-18 (mesma devolução de X3) | 2026-01-06 (mesma devolução de X3) | R$ 379,95 |
| X5 | 2025-11-28 | 1067 / 40 | 2025-12-08 | 2025-12-17 | R$ 205,60 |
| X6 | 2025-11-15 | 1180 / 40 | 2025-12-12 | 2025-12-12 (mesmo dia) | R$ 256,90 |
| X7 | 2025-11-12 | 1197 / 38 | 2025-12-09 | 2025-12-12 | R$ 357,60 |
| X8 | 2025-11-24 | 1144 / 40 | 2025-12-08 | 2025-12-08 (mesmo dia) | R$ 256,90 |

**X3 e X4 são o mesmo par de devoluções** (as duas mesmas ordens de devolução) reclamando as 2
linhas diferentes de UMA ÚNICA fatura — ou seja, o pedido inteiro (2 produtos) parece ter sido
"devolvido" duas vezes por completo, uma vez em 18/12/2025 e outra em 06/01/2026.

### Qual é o indício mais forte de lançamento duplicado real no DAPIC

- **X1, X6 e X8** são o indício MAIS FORTE de duplicata real de lançamento: as duas devoluções
  aconteceram no **mesmo dia**, com o **mesmo cliente**, **mesmo produto/tamanho** e **mesmo
  valor**. É extremamente improvável que um cliente devolva fisicamente a mesma peça duas vezes no
  mesmo dia — o cenário mais plausível é um erro operacional no PDV (bateu a devolução duas vezes,
  ou corrigiu um erro de digitação criando uma segunda ordem em vez de editar a primeira).
- **X3/X4** é o segundo indício mais forte: as mesmas 2 ordens de devolução reclamam as 2 MESMAS
  linhas de uma única fatura, só que em datas diferentes (18/12 e 06/01, ~19 dias de diferença).
  Isso é consistente com o pedido inteiro tendo sido registrado como devolvido duas vezes (talvez
  uma reversão/correção que deveria ter cancelado a primeira ordem, mas criou uma segunda em vez
  disso).
- **X2, X5 e X7** são os casos onde a hipótese de "2ª compra real fora da janela" é mais plausível:
  as duas devoluções aconteceram em dias DIFERENTES (não no mesmo dia, com 1-9 dias de intervalo), o
  que é compatível com o cliente tendo comprado o mesmo modelo/tamanho mais de uma vez (preço
  idêntico é comum quando não há reajuste no período) e devolvido cada unidade separadamente — só
  que nossa coleta encontrou UMA fatura só pra explicar as duas. Isso pode significar que a 2ª
  compra real aconteceu via uma troca registrada só dentro do `vendaspdv` (linha Venda+Devolução na
  mesma ordem, sem fatura), fora do universo de Sale(fatura) que este módulo cobre — não dá pra
  confirmar com os dados coletados aqui, ficaria para uma investigação futura dedicada.

## 7. Limitações e bloqueios encontrados

- **Corte real de histórico**: faturas não existem antes de 2025-09-19 e devoluções não existem
  antes de 2025-11-24, mesmo pedindo desde 2015 — não é uma limitação deste script, é o histórico
  real que a API do DAPIC expõe pro canal cd-atacado.
- **RegistrosPorPagina**: a API ignora o valor pedido (testado com 1000 e 5000) e sempre devolve no
  máximo 200 registros por página — a paginação funciona do mesmo jeito (olhando `TotalPaginas`),
  só demora mais chamadas que o esperado pela documentação.
- **113 linhas sem candidato** (10,4% do universo, R$ 42.262,01) não foram investigadas a fundo —
  ver hipótese na seção 4.
- Nenhuma falha de resolução de `Cliente.Id` nesta coleta (813/813) — diferente do risco
  mencionado no pedido original, não foi um problema real nesta rodada.
