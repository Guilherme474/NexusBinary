# Ativação segura do Chat Geral Nexus

**Importante:** os blocos abaixo são regras de integração, não um ruleset completo para substituir as regras atuais do projeto Firebase. O Nexus já utiliza Firestore para outras funções. Antes de publicar, mescle os blocos nos rulesets existentes e preserve todas as regras atuais do Nexus. Não publique este documento inteiro como ruleset.

## Firestore

Dentro de `service cloud.firestore { match /databases/{database}/documents { ... } }`, adicione os helpers e matches abaixo. Mantenha os matches existentes de `admins`, histórico, usuários e demais coleções.

```javascript
function chatSignedIn() { return request.auth != null; }
function chatAdmin() {
  return chatSignedIn()
    && exists(/databases/$(database)/documents/admins/$(request.auth.uid))
    && get(/databases/$(database)/documents/admins/$(request.auth.uid)).data.role == 'admin'
    && get(/databases/$(database)/documents/admins/$(request.auth.uid)).data.active == true;
}
function chatNotBanned() {
  return chatSignedIn()
    && (!exists(/databases/$(database)/documents/chatUsers/$(request.auth.uid))
      || get(/databases/$(database)/documents/chatUsers/$(request.auth.uid)).data.banned != true);
}
match /chatUsers/{userId} {
  allow read: if chatSignedIn() && (request.auth.uid == userId || chatAdmin());
  allow create: if chatSignedIn() && request.auth.uid == userId
    && request.resource.data.keys().hasOnly(['displayName','photoURL','createdAt'])
    && request.resource.data.displayName is string
    && request.resource.data.displayName.size() <= 60
    && request.resource.data.photoURL is string
    && request.resource.data.createdAt == request.time;
  allow update: if chatAdmin() || (chatSignedIn() && request.auth.uid == userId
    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['displayName','photoURL'])
    && request.resource.data.displayName is string
    && request.resource.data.displayName.size() <= 60
    && request.resource.data.photoURL is string);
  allow delete: if chatAdmin();
}
match /chatPresence/{userId} {
  allow read: if chatSignedIn() && chatNotBanned();
  allow create, update: if chatSignedIn() && request.auth.uid == userId
    && request.resource.data.uid == userId
    && request.resource.data.displayName is string
    && request.resource.data.online is bool
    && request.resource.data.lastHeartbeat == request.time
    && request.resource.data.expiresAt is timestamp;
  allow delete: if chatAdmin() || (chatSignedIn() && request.auth.uid == userId);
}
match /chatChannels/{channelId} {
  allow read: if chatSignedIn() && chatNotBanned() && channelId == 'geral';
  allow write: if chatAdmin();
  match /messages/{messageId} {
    allow read: if chatSignedIn() && chatNotBanned() && channelId == 'geral';
    allow create: if chatSignedIn() && chatNotBanned() && channelId == 'geral'
      && request.resource.data.senderId == request.auth.uid
      && request.resource.data.senderIsAdmin == chatAdmin()
      && request.resource.data.senderName is string
      && request.resource.data.senderName.size() <= 60
      && request.resource.data.type in ['text','image','video','audio']
      && request.resource.data.text is string
      && request.resource.data.text.size() <= 2000
      && request.resource.data.createdAt == request.time
      && request.resource.data.pinned == false
      && request.resource.data.keys().hasOnly(['senderIsAdmin','senderId','senderName','senderPhoto','type','text','createdAt','replyTo','media','reactions','pinned']);
    allow update: if chatAdmin() || (chatSignedIn() && chatNotBanned()
      && resource.data.senderId == request.auth.uid
      && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['reactions'])
      && request.resource.data.reactions is map);
    allow delete: if chatAdmin();
  }
  match /{document=**} { allow read, write: if false; }
}
```

## Firebase Storage

Mescle este match dentro de `service firebase.storage { match /b/{bucket}/o { ... } }`. Preserve regras já existentes.

```javascript
function chatStorageAdmin() {
  return request.auth != null
    && firestore.exists(/databases/(default)/documents/admins/$(request.auth.uid))
    && firestore.get(/databases/(default)/documents/admins/$(request.auth.uid)).data.role == 'admin'
    && firestore.get(/databases/(default)/documents/admins/$(request.auth.uid)).data.active == true;
}
match /chat/geral/{userId}/{fileName} {
  allow read: if request.auth != null;
  allow write: if request.auth != null && request.auth.uid == userId
    && request.resource != null
    && ((request.resource.contentType.matches('image/(jpeg|png|webp|gif)')
          && request.resource.size <= 10 * 1024 * 1024)
      || (request.resource.contentType.matches('video/(mp4|webm|quicktime)')
          && request.resource.size <= 50 * 1024 * 1024)
      || (request.resource.contentType.matches('audio/(webm|mp4|mpeg|ogg|wav)')
          && request.resource.size <= 10 * 1024 * 1024));
  allow delete: if chatStorageAdmin() || (request.auth != null && request.auth.uid == userId);
}
```

## Antes de publicar
1. Confirme que o Firebase Storage está habilitado no projeto `nexus-binary`.
2. Mescle os blocos com as regras atuais, sem apagar regras usadas pelo Radar, histórico, autenticação ou outras telas.
3. Publique primeiro em ambiente de teste, se disponível.
4. Teste uma conta comum, uma conta ADMIN, upload dentro/fora dos limites e uma conta banida.
5. Não habilite acesso público aos arquivos ou às mensagens.
