"use strict";

// Contrato limpo entre os motores e as futuras estratégias Nexus.
// A implementação permanece intencionalmente vazia até a definição das novas regras.
const ENGINE_STRATEGY_STATUS = "WAITING_FOR_NEW_RULES";

function analyzeCandidate() {
  return null;
}

function isEligible() {
  return false;
}

function selectCandidates() {
  return [];
}

module.exports = Object.freeze({
  ENGINE_STRATEGY_STATUS,
  analyzeCandidate,
  isEligible,
  selectCandidates
});
