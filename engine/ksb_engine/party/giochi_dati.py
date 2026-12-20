"""Contenuti pronti per i giochi della festa (tutti personalizzabili e integrabili dalla regia).

Nelle liste di parole il trattino basso unisce le parole composte (pupazzo_di_neve)."""


def words(s: str) -> list[str]:
    return [w.replace("_", " ") for w in s.split()]

# ------------------------------------------------------------------ Disegna e indovina
DISEGNA = {
    "facile": """gatto cane casa sole luna albero fiore pesce mela banana pizza gelato torta palla macchina bicicletta
treno aereo barca nave cappello scarpa occhiali ombrello chiave libro matita orologio telefono televisione chitarra
tamburo stella nuvola pioggia neve pupazzo_di_neve montagna mare spiaggia isola ponte castello corona fantasma
ragno serpente tartaruga coniglio elefante giraffa leone uccello farfalla ape fungo carota uva fragola uovo
panino forchetta bicchiere bottiglia candela lampadina letto sedia tavolo porta finestra scala razzo robot
cuore occhio naso mano piede orecchio bocca dente arcobaleno fuoco""",
    "medio": """sirena drago unicorno pirata astronauta cowboy mago strega vampiro zombie supereroe ninja principessa
dinosauro pinguino canguro polpo squalo balena coccodrillo gufo pavone fenicottero scoiattolo lumaca medusa
vulcano cascata deserto igloo faro mulino tenda grattacielo piramide torre_di_Pisa Colosseo semaforo rotonda
spaghetti lasagne sushi hamburger patatine popcorn caffè cornetto ciambella anguria ananas peperoncino
lavatrice frigorifero aspirapolvere microonde phon spazzolino forbici martello cacciavite trapano lucchetto
paracadute mongolfiera elicottero sottomarino trattore ambulanza monopattino skateboard altalena scivolo
calamita bussola mappa tesoro telescopio microscopio karaoke microfono discoteca palloncino regalo
compleanno matrimonio Babbo_Natale albero_di_Natale renna pupazzo calzino guanto sciarpa costume_da_bagno""",
    "difficile": """gravità eco nostalgia sbadiglio solletico singhiozzo starnuto pettegolezzo selfie influencer
ingorgo coda_alle_poste lunedì_mattina dieta sciopero bolletta wifi password batteria_scarica ritardo
traffico vacanza sveglia riunione karaoke_stonato ballo_di_gruppo fuochi_d'artificio caccia_al_tesoro
pigiama_party colpo_di_fulmine gelosia vergogna mal_di_testa jet_lag déjà-vu equilibrio ombra riflesso
eclissi terremoto tsunami tornado miraggio letargo metamorfosi fotosintesi evoluzione democrazia
Gioconda Cenerentola Pinocchio Biancaneve Peter_Pan Robin_Hood Frankenstein Dracula Titanic Superman""",
}

# ------------------------------------------------------------------ L'impostore
IMPOSTORE = {
    "Cibo": "pizza lasagne tiramisù carbonara risotto gelato cornetto panettone sushi kebab hamburger patatine arancino polenta minestrone",
    "Luoghi": "spiaggia ospedale scuola aeroporto supermercato palestra cinema discoteca chiesa biblioteca stazione campeggio museo zoo ristorante",
    "Animali": "gatto cane cavallo mucca gallina leone tigre elefante giraffa pinguino delfino squalo aquila serpente coniglio",
    "Oggetti": "ombrello forbici chitarra frigorifero lavatrice telecomando occhiali orologio zaino candela specchio cuscino martello bicicletta valigia",
    "Mestieri": "medico pompiere poliziotto cuoco parrucchiere idraulico maestro dentista pilota cameriere contadino astronauta giornalista avvocato meccanico",
    "Sport": "calcio tennis nuoto sci pallavolo basket ciclismo boxe golf rugby surf scherma equitazione atletica bowling",
    "Feste": "Natale Capodanno Pasqua Carnevale Halloween compleanno matrimonio laurea battesimo Ferragosto San_Valentino",
}
# coppie per la variante "infiltrato" (l'impostore riceve una parola simile)
INFILTRATO = [
    ("pizza", "focaccia"), ("gelato", "granita"), ("mare", "lago"), ("gatto", "tigre"), ("cane", "lupo"), ("treno", "metropolitana"),
    ("caffè", "tè"), ("cinema", "teatro"), ("chitarra", "violino"), ("calcio", "rugby"), ("tennis", "ping pong"), ("Natale", "Capodanno"),
    ("matrimonio", "battesimo"), ("ospedale", "farmacia"), ("aereo", "elicottero"), ("spiaggia", "piscina"), ("montagna", "collina"),
    ("vino", "birra"), ("pasta", "riso"), ("sole", "luna"), ("pioggia", "neve"), ("scuola", "università"), ("medico", "infermiere"),
    ("re", "principe"), ("fantasma", "zombie"), ("vampiro", "lupo mannaro"), ("pinguino", "gabbiano"), ("squalo", "delfino"),
    ("telefono", "tablet"), ("divano", "letto"), ("forchetta", "cucchiaio"), ("cornetto", "ciambella"), ("discoteca", "pub"),
    ("karaoke", "concerto"), ("supermercato", "mercato"), ("bicicletta", "monopattino"), ("orologio", "sveglia"), ("lasagne", "cannelloni"),
]

# ------------------------------------------------------------------ Chi di noi?
CHI_DI_NOI = [
    "si addormenterebbe al cinema", "arriverebbe in ritardo al proprio matrimonio", "sopravviverebbe a un'apocalisse zombie",
    "diventerebbe famoso su TikTok", "piangerebbe guardando un cartone animato", "mangerebbe la pizza con l'ananas",
    "dimenticherebbe il compleanno del partner", "vincerebbe un talent show", "si perderebbe col navigatore acceso",
    "farebbe amicizia con uno sconosciuto in fila alla posta", "canterebbe sotto la doccia a squarciagola",
    "risponderebbe a un messaggio dopo tre giorni", "organizzerebbe una festa a sorpresa", "comprerebbe una cosa inutile in TV",
    "andrebbe a vivere su un'isola deserta", "ballerebbe sul tavolo a fine serata", "finirebbe il frigorifero di notte",
    "parlerebbe con le piante", "si farebbe un tatuaggio di cui pentirsi", "perderebbe le chiavi di casa due volte in un giorno",
    "diventerebbe sindaco del paese", "scriverebbe un libro di cucina", "partirebbe all'improvviso per un viaggio",
    "riderebbe a un funerale", "farebbe uno scherzo al capo", "adotterebbe dieci gatti", "si commuoverebbe a un matrimonio",
    "passerebbe un weekend intero sul divano", "litigherebbe con il navigatore", "vincerebbe alla lotteria e lo terrebbe segreto",
    "si travestirebbe per Halloween anche a 80 anni", "conosce a memoria tutte le canzoni di Sanremo", "inizierebbe una dieta lunedì e la finirebbe martedì",
    "manderebbe un vocale di 10 minuti", "si iscriverebbe in palestra senza mai andarci", "fotograferebbe ogni piatto al ristorante",
    "si sveglierebbe alle 5 per vedere l'alba", "si offenderebbe per uno spoiler", "comprerebbe un'auto solo per il colore",
    "farebbe il karaoke da solo in macchina", "guarderebbe una serie tutta in una notte", "sbaglierebbe il nome di qualcuno appena conosciuto",
    "diventerebbe un cuoco stellato", "cadrebbe dalla sedia ridendo", "risponderebbe al telefono durante un film",
    "si perderebbe in un centro commerciale", "farebbe la spesa e dimenticherebbe la cosa più importante", "racconterebbe la stessa barzelletta tre volte",
    "sarebbe il primo a lasciare la festa", "sarebbe l'ultimo a lasciare la festa", "si metterebbe a ballare appena parte la musica",
    "avrebbe più follower del proprio cane", "si lamenterebbe del freddo ad agosto", "terrebbe il broncio per una settimana",
    "dormirebbe con il pigiama di Natale tutto l'anno", "imparerebbe una lingua solo per fare colpo", "farebbe un cosplay perfetto",
    "andrebbe in TV a un quiz", "si farebbe crescere la barba (o i capelli) fino a terra", "aprirebbe un ristorante e lo chiuderebbe dopo un mese",
]

# ------------------------------------------------------------------ Il sondaggio
SONDAGGIO = [
    "Una cosa che si porta in spiaggia", "Un cibo che si mangia a Natale", "Una cosa che si fa appena svegli", "Un animale che fa paura",
    "Una scusa per arrivare in ritardo", "Un posto dove si perde sempre qualcosa", "Una cosa che si trova in ogni cucina",
    "Un cantante italiano famoso", "Un motivo per litigare in macchina", "Una cosa che si fa in vacanza", "Un frutto rosso",
    "Una cosa che si dice al telefono", "Un regalo di Natale banale", "Un lavoro pericoloso", "Una cosa che si mette in valigia",
    "Uno sport che si guarda in TV", "Un ingrediente della pizza", "Un supereroe", "Una cosa che fa ridere i bambini",
    "Un piatto tipico italiano", "Una cosa che si fa la domenica", "Un oggetto che si perde spesso", "Un colore che sta bene a tutti",
    "Una cosa che non può mancare a una festa", "Un'app che usi ogni giorno", "Un cartone animato famoso", "Una città italiana da visitare",
    "Una cosa che si compra al supermercato ogni settimana", "Un animale domestico", "Un modo per rilassarsi", "Un mestiere che sognavi da piccolo",
    "Una cosa che fa arrabbiare in coda", "Una parola che dice sempre la mamma", "Una cosa che si fa a Capodanno", "Un dolce italiano",
    "Una cosa che si trova in borsa", "Un film di Natale", "Una bevanda estiva", "Una cosa che si fa in palestra", "Un insetto fastidioso",
    "Una cosa che c'è in un matrimonio", "Un gioco da tavolo", "Un modo per dire che sei stanco", "Un nome da cane", "Una cosa rotonda",
    "Una cosa che si fa al mare", "Una cosa che si sente di notte", "Un posto dove non si può usare il telefono", "Un regalo per la festa della mamma",
    "Una cosa che si mangia con le mani", "Una canzone da cantare in macchina", "Un mezzo di trasporto", "Una cosa che fa il nonno",
    "Una cosa fredda", "Un ortaggio verde", "Una cosa che si fa quando piove", "Un personaggio delle fiabe", "Una marca di automobili",
]

# ------------------------------------------------------------------ Più o meno
# (domanda, valore, unità, tipo) — tipo "anno" usa scarti in anni, gli altri in proporzione
PIU_O_MENO = [
    ("Quanti metri è alta la Torre Eiffel (con le antenne)?", 330, "m", ""),
    ("Quanti metri è alto il Monte Everest?", 8849, "m", ""),
    ("Quante ossa ha il corpo di un adulto?", 206, "ossa", ""),
    ("Quanti tasti ha un pianoforte?", 88, "tasti", ""),
    ("Quanti Paesi fanno parte dell'Unione Europea?", 27, "Paesi", ""),
    ("Quante regioni ha l'Italia?", 20, "regioni", ""),
    ("Quanti canti ha la Divina Commedia?", 100, "canti", ""),
    ("Quante caselle ha una scacchiera?", 64, "caselle", ""),
    ("Quanti denti ha un adulto (compresi quelli del giudizio)?", 32, "denti", ""),
    ("Quanti km è lunga la maratona (arrotondati)?", 42, "km", ""),
    ("A quanti km dalla Terra si trova la Luna (in media)?", 384400, "km", ""),
    ("Quanti minuti ci sono in un giorno?", 1440, "minuti", ""),
    ("Quante ore ci sono in una settimana?", 168, "ore", ""),
    ("Quanti secondi ci sono in un'ora?", 3600, "secondi", ""),
    ("In che anno Colombo arrivò in America?", 1492, "", "anno"),
    ("In che anno è nata l'Italia unita?", 1861, "", "anno"),
    ("In che anno l'uomo è sbarcato sulla Luna?", 1969, "", "anno"),
    ("In che anno è caduto il Muro di Berlino?", 1989, "", "anno"),
    ("In che anno sono arrivate in tasca le monete e banconote in euro?", 2002, "", "anno"),
    ("In che anno è nato Leonardo da Vinci?", 1452, "", "anno"),
    ("In che anno è nato Dante Alighieri?", 1265, "", "anno"),
    ("In che anno è affondato il Titanic?", 1912, "", "anno"),
    ("In che anno si è svolto il primo Festival di Sanremo?", 1951, "", "anno"),
    ("In che anno si è corso il primo Giro d'Italia?", 1909, "", "anno"),
    ("In che anno è stata fondata Roma (secondo la tradizione, avanti Cristo)?", 753, "a.C.", "anno"),
    ("In che anno è entrata in vigore la Costituzione italiana?", 1948, "", "anno"),
    ("Quanti Mondiali di calcio ha vinto l'Italia?", 4, "Mondiali", ""),
    ("Quanti Mondiali di calcio ha vinto il Brasile?", 5, "Mondiali", ""),
    ("Quanti giocatori per squadra ci sono in campo nel rugby a 15?", 15, "giocatori", ""),
    ("Quanti anni è durata la Guerra dei cent'anni?", 116, "anni", ""),
    ("A quanti gradi Fahrenheit bolle l'acqua?", 212, "°F", ""),
    ("Quanti gradi è lo zero assoluto (Celsius, arrotondato)?", -273, "°C", "somma"),
    ("Quanti elementi ha la tavola periodica?", 118, "elementi", ""),
    ("Quanti pianeti ci sono nel Sistema solare?", 8, "pianeti", ""),
    ("Quante lune ha Marte?", 2, "lune", ""),
    ("Quanti cuori ha un polpo?", 3, "cuori", ""),
    ("Quante vertebre ha nel collo una giraffa?", 7, "vertebre", ""),
    ("Quante zampe ha un ragno?", 8, "zampe", ""),
    ("Quante sinfonie ha composto Beethoven?", 9, "sinfonie", ""),
    ("Quante stelle ci sono sulla bandiera degli Stati Uniti?", 50, "stelle", ""),
    ("Quante stelle ci sono sulla bandiera europea?", 12, "stelle", ""),
    ("Quanti metri è alto il Burj Khalifa di Dubai?", 828, "m", ""),
    ("Quanti km è lungo il fiume Po (circa)?", 652, "km", ""),
    ("Quanti ettari è grande la Città del Vaticano (circa)?", 44, "ettari", ""),
    ("Quanti dalmata ci sono nel titolo del famoso film Disney?", 101, "dalmata", ""),
    ("Quanti erano i ladroni di Alì Babà?", 40, "ladroni", ""),
    ("Quanti libri ci sono nella saga principale di Harry Potter?", 7, "libri", ""),
    ("Quanti km orari può raggiungere un ghepardo (circa)?", 110, "km/h", ""),
    ("Quanti metri può essere lunga una balenottera azzurra (circa)?", 30, "m", ""),
    ("Quanti giorni ha un anno bisestile?", 366, "giorni", ""),
    ("Quante corde ha un violino?", 4, "corde", ""),
    ("Quante squadre ci sono in Serie A?", 20, "squadre", ""),
    ("Quanti minuti dura una partita di calcio (tempi regolamentari)?", 90, "minuti", ""),
    ("Quanti cerchi ci sono nel simbolo delle Olimpiadi?", 5, "cerchi", ""),
    ("Quanti km sono il diametro della Terra (circa)?", 12742, "km", ""),
    ("Quanti km al secondo viaggia la luce (circa)?", 300000, "km/s", ""),
    ("Quanti metri è alta (circa) la Torre di Pisa?", 56, "m", ""),
    ("Quante facce ha un dado normale?", 6, "facce", ""),
    ("Quante carte ci sono in un mazzo di carte francesi senza jolly?", 52, "carte", ""),
    ("Quante carte ci sono in un mazzo di carte napoletane?", 40, "carte", ""),
    ("Quanti grammi pesa un litro d'acqua?", 1000, "g", ""),
    ("Quanti anni aveva Mozart quando morì?", 35, "anni", ""),
    ("Quanti giorni impiega la Luna a girare intorno alla Terra (circa)?", 27, "giorni", ""),
    ("Quanti nani accompagnano Biancaneve?", 7, "nani", ""),
    ("Quanti litri di sangue ha in media un adulto (circa)?", 5, "litri", ""),
]
