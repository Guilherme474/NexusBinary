// NEXUS: a lista "Acessos comerciais" não pertence à tela Ajustes.
// O gerenciamento de usuários e assinaturas existe exclusivamente no
// Painel Administrativo (admin-dashboard.js). Este arquivo permanece como
// compatibilidade para clientes antigos que ainda tentem carregá-lo.
(function(){
  document.getElementById('nexusAdminAccountsRow')?.remove();
  document.querySelectorAll('.nexus-admin-users').forEach(el=>el.remove());
})();
