# Monster Fighter — Nightfall

Gioco browser con combattimento contro CPU e duelli privati 1 contro 1 tramite codice stanza.

## File principali

- `index.html`: gioco, grafica, roster e controlli PC/mobile.
- `server.js`: server HTTP + WebSocket. Serve il gioco sulla pagina principale e gestisce le stanze su `/ws`.
- `package.json`: dipendenza WebSocket e comando di avvio.
- `render.yaml`: configurazione per un unico servizio web Node su Render.

## Avvio in locale

Serve Node.js 20 o superiore.

```bash
npm install
npm start
```

Apri `http://localhost:3000`. Per il duello, apri lo stesso indirizzo anche sul secondo dispositivo; il campo server viene compilato automaticamente. Il pulsante “Crea stanza” genera un codice di 6 caratteri da condividere con il secondo giocatore.

## Pubblicazione su Render

Il progetto è configurato come **un solo servizio web**: lo stesso processo serve sia il gioco sia il server WebSocket.

1. Collega il repository GitHub a Render.
2. In Render crea un nuovo **Blueprint** selezionando questo repository.
3. Controlla la configurazione letta da `render.yaml` e conferma la creazione del servizio `monster-fighter-duel`.
4. Quando il deploy termina, apri l'indirizzo `https://…onrender.com` assegnato da Render.
5. Il campo “Server online” userà automaticamente lo stesso indirizzo e la connessione WebSocket `/ws`.

Il controllo `/health` restituisce lo stato del servizio. Le stanze sono in memoria: se il server viene riavviato, le stanze in corso vengono chiuse e vanno ricreate.

## Controlli

- PC: WASD o frecce per muoversi; mouse/click o Spazio per attaccare; X per la super.
- Telefono: levetta sinistra per muoversi; con la levetta destra si mira e, **rilasciandola dopo aver scelto una direzione**, parte un colpo; il pulsante Super resta separato.

Il server inoltra gli aggiornamenti di posizione e gli eventi di attacco ai due client della stanza. È pensato per duelli privati casuali, non per tornei competitivi con anti-cheat.
