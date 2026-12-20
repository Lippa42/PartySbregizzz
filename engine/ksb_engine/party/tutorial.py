"""Mini tutorial sullo schermo: poche schermate spiritose per gioco, le fa avanzare la regia."""
from __future__ import annotations

# ogni schermata: (emoji, titolo, testo). Brevi: si leggono da lontano, sul divano.
SLIDES: dict[str, list[tuple[str, str, str]]] = {
    "festa": [
        ("📱", "Prendete il telefono", "Inquadrate il QR sullo schermo. Niente app da scaricare, niente password da ricordare: solo un nome. Possibilmente non «Pippo2»."),
        ("🎤", "Chiedete le canzoni", "Dalla scheda Canzoni scegliete cosa cantare. La regia approva. La regia ha sempre ragione."),
        ("🏆", "Si gioca a punti", "Quiz, immagini, disegni: ogni gioco dà punti per la classifica della serata. Chi vince non deve lavare i piatti (forse)."),
    ],
    "quiz": [
        ("❓", "Il quiz", "Domanda sullo schermo, quattro risposte sul telefono. Toccate quella giusta."),
        ("⚡", "Più veloci, più punti", "Rispondere subito vale di più. Rispondere subito e sbagliato vale zero, ma con stile."),
        ("📊", "Classifica ogni 5 domande", "Così sapete chi prendere in giro. Va avanti da solo: niente telecomando da contendersi."),
    ],
    "image": [
        ("🔍", "Indovina l'immagine", "Si parte da un dettaglio minuscolo, poi la foto si allarga piano piano."),
        ("🙋", "Prenotatevi", "Appena la riconoscete premete il pulsante sul telefono e ditela ad alta voce. La regia giudica, senza ricorsi."),
        ("📸", "Mandatene voi", "Le foto le caricano gli ospiti dalla scheda «Manda». Chi carica una foto indovinata prende un bonus."),
    ],
    "continua": [
        ("🎤", "Continua tu!", "Parte una canzone. Chi se la sente preme «Vado io!» sul telefono. Il primo canta."),
        ("🤫", "La musica si ferma", "In un punto a sorpresa il karaoke tace: si continua a cappella, a memoria. Coraggio."),
        ("👍", "Il pubblico vota", "Gli altri votano dal telefono: ha azzeccato le parole? Se vince il sì, punti al cantante. Chi vota con la maggioranza prende un piccolo bonus."),
        ("▶️", "La prova del nove", "Dopo il voto si sente il pezzo vero. Lì si vede chi ha inventato le parole."),
    ],
    "testo": [
        ("📝", "Completa il testo", "Si ascolta un pezzo di canzone, poi alcune parole spariscono."),
        ("✍️", "Scrivetele voi", "Dal telefono scrivete le parole mancanti. Gli errori di battitura si perdonano, le parole inventate no."),
    ],
    "disegna": [
        ("🎨", "Disegna e indovina", "A turno uno disegna una parola segreta, gli altri indovinano scrivendo dal telefono."),
        ("🚫", "Regole d'oro", "Niente lettere, niente numeri, niente gesti disperati. Il talento artistico è facoltativo."),
    ],
    "impostore": [
        ("🕵️", "L'impostore", "Tutti ricevono la stessa parola segreta. Tutti tranne uno: l'impostore, che non sa niente."),
        ("🗣️", "Un indizio a testa", "A turno dite una parola collegata. Né troppo facile (l'impostore capisce) né troppo difficile (sembrate voi l'impostore)."),
        ("🗳️", "Si vota", "Votate chi secondo voi bluffa. Se lo prendete, l'impostore ha un'ultima occasione per indovinare la parola."),
    ],
    "chidinoi": [
        ("👉", "Chi di noi?", "Esce una frase tipo «Chi di noi arriverebbe in ritardo al proprio matrimonio?»."),
        ("🗳️", "Votate qualcuno", "Dal telefono scegliete il più adatto. Il voto è segreto, le conseguenze no."),
    ],
    "sondaggio": [
        ("📊", "Il sondaggio", "Esce una domanda e ognuno scrive la risposta che darebbe la maggior parte delle persone."),
        ("🎯", "Pensate come gli altri", "Più gente scrive la vostra stessa risposta, più punti prendete. L'originalità qui non paga."),
    ],
    "piuomeno": [
        ("⬆️", "Più o meno", "Una domanda con un numero per risposta: quanti anni ha, quanto pesa, quanti sono."),
        ("🎯", "Avvicinatevi", "Scrivete il numero dal telefono: vince chi ci va più vicino. Sparare a caso è ammesso, ma si vede."),
    ],
}

TITLES = {"festa": "Come funziona la festa", "quiz": "Quiz", "image": "Indovina l'immagine", "continua": "Continua tu!",
          "testo": "Completa il testo", "disegna": "Disegna e indovina", "impostore": "L'impostore", "chidinoi": "Chi di noi?",
          "sondaggio": "Il sondaggio", "piuomeno": "Più o meno"}


def slide(game: str, i: int) -> dict | None:
    s = SLIDES.get(game) or []
    if not 0 <= i < len(s):
        return None
    e, t, x = s[i]
    return {"game": game, "title": TITLES.get(game, ""), "i": i, "n": len(s), "emoji": e, "head": t, "text": x}
