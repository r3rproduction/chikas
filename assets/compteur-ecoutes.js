/* ============================================================================
   Compteur d'écoutes en direct — portail Chikas (adapté du compteur
   du portail principal, 5 déc. 2026)
   ----------------------------------------------------------------------------
   Base 0 : aucun total « de tous les temps » connu pour Chikas (le
   distributeur ne donne que 30 jours : ~0 écoutes, 0 € — Free Music
   Distribution, données à jour au 1er déc. 2026, vérifiées 5 déc. 2026).
   Le compteur affiche donc les lectures du portail comptées par le
   serveur, à partir de 0 — jamais un chiffre inventé.

   ÉTAT SERVEUR (vérifié 6 déc. 2026) : le serveur fame-server v1.3.39
   ne connaît PAS la route GET /api/listens/total (404 « Route
   inconnue ») — les endpoints /api/listens/* sont à créer côté
   serveur (v1.3.40 prévue). En attendant, le compteur affiche 0 et
   « Mise à jour en pause — dernière valeur connue affichée » ; le POST
   /api/listens/play échoue silencieusement (aucune incrémentation
   locale inventée). Dès que la route existera, le compteur affichera
   les lectures du portail en direct, comme sur le portail principal.

   Chiffres distributeur 30 jours (Free Music Distribution, compte
   « SteveFame », vérifiés par navigateur le 5 déc. 2026, données à
   jour au 1er déc. 2026) : Chikas ~0 écoutes, UGC — (aucune donnée
   affichée), revenus 0 €. Détail : « Fusion Pure » — 8 écoutes sur
   7 jours. Catalogue : 2 sorties.
   ========================================================================== */
(function () {

  /* Chargement unique : si le script est inclus deux fois par erreur,
     la seconde inclusion ne crée pas une deuxième instance (deux
     minuteurs GET concurrents, deux états qui se battent sur le même
     affichage) — la première instance reste seule en place. */
  if (window.__FameEcoutesInit) return;
  window.__FameEcoutesInit = true;

  /* --- Constantes -------------------------------------------------------- */
  var URL_SERVEUR = 'https://fame-server.thastevefame.workers.dev';
  var SITE = 'chikas';
  var BASE_APPROXIMATIVE = 0; /* aucun total « de tous les temps » connu pour Chikas — le compteur part de 0 et ne compte que les lectures du portail (serveur). */
  var INTERVALLE_TOTAL_MS = 60000; /* GET /api/listens/total toutes les 60 s (G-02) */
  var INTERVALLE_TABLEAU_MS = 900000; /* grand tableau « En chiffres » : relecture du total toutes les 15 min (décision Steve 5 déc. 2026) */

  /* Compteurs par artiste : Chikas seule — pas de total « de tous les temps » connu. */
  /* Chikas seule : aucun autre artiste n'est compté ici. */
  var COMPTEURS_ARTISTES = {
    'chikas': null
  };

  /* Chiffres distributeur 30 jours (Free Music Distribution) : Chikas seule. */
  var DISTRIBUTEUR_30J = {
    'chikas':          { ecoutes: '~0',  ugc: null,       revenus: '0 €' }
  };
  /* Pas de total label ici : ce compteur est celui de Chikas seule. */
  var DELAI_POST_MS = 5000;       /* timeout du POST de signalement */
  var DELAI_GET_MS = 5000;        /* timeout du GET du total */

  /* --- État -------------------------------------------------------------- */
  var derniereCleSignalee = null; /* clé de chargement (mp3_url) du
                                     dernier signalement envoyé : un seul
                                     signalement par chargement de titre */
  var dernierTotalConnu = BASE_APPROXIMATIVE; /* 0 : aucune lecture comptée pour l'instant, jamais inventé */
  var dernierAujourdhuiConnu = null;     /* null = inconnu, on affiche « — » */
  var derniereMajOk = null;       /* Date du dernier GET réussi (null = aucun) */
  var getEnEchec = false;         /* le dernier GET a échoué */
  var minuteurTotal = null;
  var minuteurHorloge = null;
  var minuteurTableau = null; /* grand tableau : relecture toutes les 15 min */

  /* --- Petits outils ------------------------------------------------------ */
  function estEn() {
    if (typeof isEn === 'function') {
      try { return isEn(); } catch (e) {}
    }
    return (document.documentElement.lang || 'fr') === 'en';
  }

  function texte(fr, en) { return estEn() ? en : fr; }

  function formaterNombre(n) {
    try {
      return Number(n).toLocaleString(estEn() ? 'en-US' : 'fr-FR');
    } catch (e) {
      return String(n);
    }
  }

  function genererPlayId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
      }
    } catch (e) {}
    /* Repli : UUID v4 à partir de Math.random (jamais réutilisé :
       un play_id sert une seule fois). */
    var s = '';
    var hex = '0123456789abcdef';
    var i;
    for (i = 0; i < 36; i++) {
      if (i === 8 || i === 13 || i === 18 || i === 23) { s += '-'; continue; }
      if (i === 14) { s += '4'; continue; }
      if (i === 19) { s += hex[8 + Math.floor(Math.random() * 4)]; continue; }
      s += hex[Math.floor(Math.random() * 16)];
    }
    return s;
  }

  function midValide(mid) {
    return typeof mid === 'string' && mid.length > 0;
  }

  function delai(signal, ms) {
    /* AbortController avec timeout, compatible anciens navigateurs. */
    if (typeof AbortController === 'function') {
      try {
        var controleur = new AbortController();
        setTimeout(function () { try { controleur.abort(); } catch (e) {} }, ms);
        return controleur.signal;
      } catch (e) {}
    }
    return signal || undefined;
  }

  /* --- Signalement d'une lecture (crochet appelé par player-engine.js) --- */
  /* mid : mid du titre (chaîne non vide exigée) ; cleChargement : mp3_url
     du titre, clé du garde-fou « un seul signalement par chargement ». */
  function signalerEcoute(mid, cleChargement) {
    try {
      if (!midValide(mid)) return; /* pas de mid valide = pas de signalement */
      if (cleChargement && cleChargement === derniereCleSignalee) return;
      if (typeof fetch !== 'function') return;
      var playId = genererPlayId();
      if (cleChargement) derniereCleSignalee = cleChargement;
      /* En arrière-plan, sans bloquer la lecture ; en cas d'échec, le
         compteur n'avance pas (aucune incrémentation locale inventée)
         — le prochain GET reflétera l'état réel du serveur. */
      fetch(URL_SERVEUR + '/api/listens/play', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ play_id: playId, site: SITE, mid: mid }),
        signal: delai(null, DELAI_POST_MS)
      }).catch(function () { /* échec silencieux : rien à inventer */ });
    } catch (e) { /* le crochet ne doit jamais lever d'exception */ }
  }

  window.FameEcoutesSignaler = signalerEcoute;

  /* --- Affichage ---------------------------------------------------------- */
  function el(id) {
    try { return document.getElementById(id); } catch (e) { return null; }
  }

  function afficherTotal() {
    var total = el('ecoutes-direct-total');
    if (total) total.textContent = formaterNombre(dernierTotalConnu);
    var auj = el('ecoutes-direct-aujourdhui');
    if (auj) {
      auj.textContent = (dernierAujourdhuiConnu == null) ?
        '—' : formaterNombre(dernierAujourdhuiConnu);
    }
  }

  /* --- Compteurs par artiste ---------------------------------------------- */
  /* Un seul compteur : Chikas, pas de total « de tous les temps » connu -> « — ». */
  function afficherCompteursArtistes() {
    /* Chikas seule : pas de total « de tous les temps » connu -> '—'. */
    var noeud = el('compteur-chikas');
    if (noeud) noeud.textContent = '—';
  }

  /* --- Distributeur 30 jours -------------------------------------------- */
  /* Affiche les chiffres 30 jours vérifiés (Free Music Distribution)
     dans leurs propres colonnes — jamais mélangés aux compteurs
     « de tous les temps ». Appelée à chaque rafraîchissement, donc
     toutes les 15 min via le minuteur tableau (auto-analyse). */
  function afficherDistributeur30J() {
    var d = DISTRIBUTEUR_30J['chikas'];
    if (!d) return;
    var noeud = el('distributeur-30j-chikas');
    if (noeud) {
      noeud.textContent = (typeof d.ecoutes === 'number') ?
        formaterNombre(d.ecoutes) : String(d.ecoutes);
    }
    noeud = el('distributeur-ugc-chikas');
    if (noeud) noeud.textContent = (d.ugc == null) ? '—' : d.ugc;
    noeud = el('distributeur-revenus-chikas');
    if (noeud) noeud.textContent = (d.revenus == null) ? '—' : d.revenus;
  }

  function afficherMaj() {
    var texteMaj;
    if (getEnEchec) {
      texteMaj = texte(
        'Mise à jour en pause — dernière valeur connue affichée.',
        'Live update paused — showing the last known value.');
    } else if (!derniereMajOk) {
      texteMaj = texte(
        'Mis à jour à l’instant.',
        'Updated just now.');
    } else {
      var secondes = Math.max(0,
        Math.floor((Date.now() - derniereMajOk.getTime()) / 1000));
      if (secondes < 2) {
        texteMaj = texte(
          'Mis à jour à l’instant.',
          'Updated just now.');
      } else if (secondes === 1) {
        texteMaj = texte(
          'Mis à jour il y a 1 s.',
          'Updated 1 s ago.');
      } else {
        texteMaj = texte(
          'Mis à jour il y a ' + secondes + ' s.',
          'Updated ' + secondes + ' s ago.');
      }
    }
    var maj = el('ecoutes-direct-maj');
    if (maj) maj.textContent = texteMaj;
  }

  function afficherStatut() {
    var statut = el('ecoutes-direct-statut');
    if (statut) {
      /* Visible seulement quand la mise à jour est en pause. */
      statut.style.display = getEnEchec ? '' : 'none';
    }
  }

  function rafraichirAffichage() {
    afficherTotal();
    afficherCompteursArtistes();
    afficherDistributeur30J();
    afficherMaj();
    afficherStatut();
  }

  /* --- Lecture du total --------------------------------------------------- */
  function chargerTotal() {
    if (typeof fetch !== 'function') { getEnEchec = true; rafraichirAffichage(); return; }
    fetch(URL_SERVEUR + '/api/listens/total?site=' + SITE, {
      signal: delai(null, DELAI_GET_MS)
    }).then(function (reponse) {
      if (!reponse.ok) throw new Error('total HTTP ' + reponse.status);
      return reponse.json();
    }).then(function (donnees) {
      if (!donnees || typeof donnees !== 'object') throw new Error('total sans données');
      var total = donnees.total;
      if (typeof total !== 'number' || !isFinite(total) || total < 0) {
        throw new Error('total invalide');
      }
      /* Le serveur renvoie le total des lectures du portail (base 0
         pour Chikas : le compteur est exactement ce total). */
      var grandTotal = (total < BASE_APPROXIMATIVE) ? (BASE_APPROXIMATIVE + total) : total;
      dernierTotalConnu = Math.floor(grandTotal);
      var auj = (donnees.today != null) ? donnees.today : donnees.aujourdhui;
      if (typeof auj === 'number' && isFinite(auj) && auj >= 0) {
        dernierAujourdhuiConnu = Math.floor(auj);
      } else {
        dernierAujourdhuiConnu = null; /* inconnu : « — », jamais inventé */
      }
      derniereMajOk = new Date();
      getEnEchec = false;
      rafraichirAffichage();
    }).catch(function () {
      /* Échec du GET : on garde la dernière valeur connue (ou 0) et
         on l'indique. */
      getEnEchec = true;
      rafraichirAffichage();
    });
  }

  /* --- Bascule FR/EN : réappliquer les textes dynamiques ------------------ */
  function brancherLangue() {
    if (typeof setLang === 'function') {
      try {
        var _setLang = setLang;
        setLang = function (l) {
          _setLang(l);
          rafraichirAffichage();
        };
      } catch (e) {}
    }
  }

  /* --- Démarrage ----------------------------------------------------------- */
  function initialiser() {
    /* Affichage initial : 0 lecture comptée, jamais un chiffre inventé. */
    rafraichirAffichage();
    brancherLangue();
    chargerTotal();
    if (minuteurTotal) clearInterval(minuteurTotal);
    minuteurTotal = setInterval(chargerTotal, INTERVALLE_TOTAL_MS);
    if (minuteurHorloge) clearInterval(minuteurHorloge);
    /* Horloge « mis à jour il y a X s » : 1 s. */
    minuteurHorloge = setInterval(afficherMaj, 1000);
    if (minuteurTableau) clearInterval(minuteurTableau);
    /* Grand tableau « En chiffres » : relecture du total serveur
       toutes les 15 min (décision Steve 5 déc. 2026). */
    minuteurTableau = setInterval(chargerTotal, INTERVALLE_TABLEAU_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialiser);
  } else {
    initialiser();
  }

})();
