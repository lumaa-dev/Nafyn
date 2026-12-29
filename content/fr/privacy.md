---
title: Politique de confidentialité
description: Ce que cette instance Nafyn enregistre à votre sujet, pourquoi, et pendant combien de temps.
updated: 2026-12-29
---

Nafyn est un logiciel auto-hébergé : cette page décrit ce que le logiciel enregistre et pourquoi. La
personne ou l'organisation qui fait tourner cette instance décide de tout le reste, et c'est elle qu'il faut
contacter au sujet de vos données.

<!--
  Notes pour l'opérateur (non affichées - les commentaires HTML sont retirés du rendu) :

  * Vous êtes responsable du traitement. Vous pouvez modifier cette page, et vous devez le faire si votre
    déploiement fait quoi que ce soit que Nafyn ne fait pas lui-même : analytics supplémentaires, reverse
    proxy qui journalise les requêtes, sauvegardes externalisées, création de comptes qui collecte une
    adresse e-mail, etc.
  * N'ajoutez PAS votre nom ni vos coordonnées ici. La page les affiche au-dessus de ce document à partir de
    NAFYN_PRIVACY_CONTROLLER / NAFYN_PRIVACY_CONTACT, pour qu'ils restent justes sans reconstruction.
  * Ce fichier est analysé au moment du build. Une modification nécessite un rebuild (bun run build) pour
    apparaître en production.
  * Les durées de conservation ci-dessous doivent correspondre au code : les écoutes brutes utilisent
    insights.rawEventRetentionDays (1095 jours par défaut), l'étagère des écoutes récentes utilise
    retention.recentlyPlayedDays (180 jours par défaut), les sessions expirent au bout de 7 jours. Si vous
    changez ces app_settings, changez aussi cette page.
-->

## Ce qui est enregistré

Tout reste sur le serveur et la base de données de cette instance. Rien de ce qui suit n'est vendu, transmis
à des annonceurs, ni utilisé pour vous profiler sur d'autres services.

### Votre compte

Nom d'utilisateur, nom affiché facultatif, avatar facultatif, vos permissions, et les identifiants ListenBrainz /
Discogs que vous choisissez de lier. Nécessaire pour avoir un compte.

*Conservé jusqu'à la suppression de votre compte.*

### Votre profil public

Votre page de profil (`/u/<nom d'utilisateur>`) est **publique** : toute personne disposant du lien, connectée ou
non, voit votre nom affiché, votre avatar, les noms d'utilisateur ListenBrainz / Discogs que vous avez liés, le nombre
de titres de votre bibliothèque et les playlists que vous possédez et qui sont publiques. Les aperçus de lien
(Discord, réseaux sociaux) montrent la même chose. Vos playlists privées, la liste de vos titres et votre
historique d'écoute n'en font jamais partie.

*Visible tant que le compte existe. Passez une playlist en privé pour la retirer de la page.*

### Vos identifiants

Votre mot de passe sous forme de hash bcrypt (jamais le mot de passe lui-même), les passkeys que vous
enregistrez, et les jetons d'API que vous générez pour les applications Subsonic. Si vous activez les codes à deux
facteurs, le secret que votre application d'authentification partage avec Nafyn, chiffré, et la date d'activation.
Si vous connectez un compte Discord, son identifiant et son nom d'utilisateur, ainsi que les jetons que Discord remet à
Nafyn pour ce compte, chiffrés.

Si vous demandez un nouveau mot de passe depuis la page de connexion, cette demande et le type d'appareil d'où elle
vient (« Safari sur iPhone ») sont affichés sur la session utilisée en dernier, pour que vous y répondiez. Elle
n'est gardée qu'en mémoire.

*Conservés jusqu'à ce que vous les supprimiez, ou jusqu'à la suppression de votre compte. Une demande de mot de
passe disparaît après 10 minutes.*

### Connexions

Un enregistrement par connexion, contenant l'adresse IP, le user agent du navigateur utilisé et la date de dernière
utilisation, pour que vous puissiez voir vos sessions actives, déconnecter un appareil perdu et choisir un nouveau
mot de passe depuis la bonne session.

*Supprimé à l'expiration de la session (7 jours) ou peu après sa révocation.*

### Votre bibliothèque

Les morceaux auxquels vous avez accès et leur date d'ajout. Les fichiers audio sont partagés entre les
utilisateurs de l'instance, pas dupliqués par personne.

*Conservé jusqu'au retrait du morceau, ou jusqu'à la suppression de votre compte.*

### Éléments épinglés

Les albums, playlists et titres que vous avez épinglés, et la date. Vous seul·e les voyez.

*Conservés jusqu'à ce que vous les désépingliez, ou que vous supprimiez votre compte.*

### Playlists

Les playlists que vous créez, leurs membres, et qui a ajouté chaque morceau.

*Vos playlists sont supprimées avec votre compte ; les morceaux que vous avez ajoutés à la playlist de
quelqu'un d'autre restent, sans votre nom.*

### Demandes de téléchargement

Ce qui a été demandé, quand, et le résultat - l'historique des téléchargements de l'instance.

*Conservé comme trace de fonctionnement, votre compte en étant retiré lorsque vous le supprimez.*

### Imports de playlists

Lorsque vous importez une playlist depuis un autre service (depuis l'app Nafyn), les titres qu'elle contient -
titre, artiste, album, durée et code ISRC - et ce qu'il est advenu de chacun : demandé, déjà dans votre
bibliothèque, ou introuvable.

*Supprimés 30 jours après la fin de l'import, et avec votre compte.*

### Écoutes récentes

Les derniers morceaux, albums et playlists depuis lesquels vous avez lancé la lecture, pour alimenter
l'étagère « écoutes récentes ».

*Supprimé automatiquement au bout de 6 mois.*

### Historique d'écoute

Désactivé sauf si vous l'activez. Une fois actif : ce que vous avez écouté, quand, et combien de temps -
c'est ce qui alimente vos statistiques, les Replay Mix et le bilan de fin d'année.

*Les écoutes individuelles sont supprimées au bout de 3 ans ; les statistiques qui en découlent sont
conservées jusqu'à ce que vous supprimiez votre historique ou votre compte. Désactiver l'option arrête
immédiatement tout nouvel enregistrement.*

### Recommandations personnalisées

Activées sauf si vous les désactivez (Paramètres -> Confidentialité et sécurité). Nafyn construit des mix et
la page Découvrir à partir de votre bibliothèque, de ce que vous avez ajouté à des playlists, des écoutes
récentes et - seulement si l'historique d'écoute est activé - de vos écoutes. Pour cela sont conservés :

- **Vos mix** : les façons d'écouter repérées dans votre musique (un genre, une décennie, une ambiance, un
  moment de la journée), les titres de chacun, et les enregistrements suggérés avec la raison de chaque choix.
- **Un résumé de vos goûts** : une courte liste de nombres calculée à partir de votre bibliothèque et de vos
  écoutes, et les artistes que vous écoutez le plus, qui servent à classer ce que montre la page Découvrir.
- **Ce que la page Découvrir vous a montré**, à chaque visite : ce qui a été affiché, dans quel ordre, le
  contexte du classement (moment de la journée, type d'appareil, région approximative déduite de votre fuseau
  horaire), la probabilité de chaque choix, et ce que vous en avez fait dans les 30 minutes (ouvert, écouté et
  combien de temps, extrait écouté, demandé). C'est ainsi que la page apprend ce qui fonctionne, et qu'une
  nouvelle méthode de classement est vérifiée sur les visites passées avant d'être utilisée pour quiconque.

Votre bibliothèque compte aussi, de manière agrégée et anonyme, pour les recommandations des autres : un
artiste écouté par plusieurs personnes aux goûts proches peut leur être suggéré. Aucun titre que vous possédez
n'est jamais montré à quelqu'un d'autre, et les suggestions viennent uniquement du catalogue musical public.

*Les mix sont reconstruits chaque jour. Ce que la page Découvrir vous a montré est supprimé au bout de 90
jours. Désactiver l'option supprime tout immédiatement et votre bibliothèque ne compte plus pour personne.*

### Préférences

Réglages d'affichage, de lecture et de Nafyn Unity, ainsi que vos choix concernant l'historique d'écoute et les
recommandations.

*Conservé jusqu'à la suppression de votre compte.*

### Notifications

Uniquement ce que vous configurez vous-même :

- **Les webhooks** que vous ajoutez : leur nom, leur adresse et les événements qu'ils reçoivent. Une adresse
  de webhook fonctionne comme un mot de passe pour le salon où elle publie ; elle ne vous est donc jamais
  réaffichée en entier ni incluse dans votre export.
- **Les jetons d'appareils Apple**, enregistrés par l'app Nafyn sur iPhone ou iPad pour afficher
  notifications, Activités en direct et commandes « À l'écoute ». Chaque jeton est lié à la connexion qui l'a
  enregistré.
- **Les sorties suivies** : les albums et titres à venir dont vous avez demandé à être notifié, et votre fuseau
  horaire, pour que la notification arrive à minuit chez vous.

*Les jetons d'appareils sont supprimés lorsque vous vous déconnectez de cet appareil ou révoquez sa session,
et après 6 mois sans utilisation. Les sorties suivies sont supprimées 30 jours après leur sortie. Les webhooks
sont conservés jusqu'à ce que vous les supprimiez ou que vous supprimiez votre compte.*

## Ce qui sort du serveur

Nafyn interroge des services externes pour trouver et identifier la musique. Ces appels transportent ce qui
est recherché ou téléchargé - jamais votre nom d'utilisateur, l'identifiant de votre compte, ni votre
historique d'écoute.

- L'instance **slskd / Soulseek** de l'opérateur, pour chercher et télécharger des fichiers. Votre compte
  Nafyn ne lui est pas communiqué ; les identifiants slskd appartiennent à l'opérateur.
- **MusicBrainz**, pour identifier enregistrements, sorties et artistes.
- **AcoustID**, qui reçoit l'empreinte audio d'un fichier téléchargé pour confirmer qu'il s'agit du bon
  enregistrement.
- **TheAudioDB** et **Wikidata / Wikimedia Commons**, pour les biographies et photos d'artistes. Ils reçoivent
  l'identifiant ou le nom d'un artiste, jamais qui a demandé.
- **Le catalogue iTunes d'Apple**, qui reçoit le titre et l'artiste d'un titre que vous ne possédez pas quand
  vous écoutez son extrait de 30 secondes, ou quand cet extrait est analysé (tempo, tonalité, énergie...)
  pour savoir s'il a sa place dans l'un de vos mix.
- **ListenBrainz** (MetaBrainz Foundation), pour trouver des enregistrements et des artistes proches de ceux
  de vos mix, et pour afficher le nombre d'auditeurs d'un artiste. Il reçoit un identifiant d'enregistrement ou d'artiste à la fois, jamais qui a demandé ni
  pourquoi.
- **Discogs**, quand vous importez votre collection Discogs : Nafyn lit cette collection à partir du nom
  d'utilisateur Discogs que vous lui donnez.
- **Cover Art Archive**, pour récupérer les pochettes.
- **artwork.boidu.dev** et **le catalogue iTunes d'Apple**, pour trouver les pochettes animées. Ils reçoivent le
  titre, l'artiste, l'album et la durée d'un titre, jamais qui a demandé. Les pochettes animées elles-mêmes sont lues
  **directement depuis les serveurs d'Apple par votre navigateur ou votre app**, qui voient donc votre adresse IP et
  la pochette affichée. Activer « réduire les animations » sur votre appareil garde les pochettes fixes, et rien n'est
  alors chargé depuis Apple pour elles.

Une recherche textuelle que vous saisissez est transmise telle quelle à MusicBrainz et, quand vous demandez
un titre, au réseau Soulseek. C'est la seule
donnée de cette liste sur laquelle vous avez la main directement.

**Le scrobbling ListenBrainz est l'autre exception**, et seulement si vous connectez vous-même votre compte
ListenBrainz (Paramètres -> Profil) : chaque titre que vous écoutez (titre, artiste, album, durée, ses
identifiants MusicBrainz et moment de l'écoute) est alors envoyé à *votre* compte ListenBrainz, selon la
politique de confidentialité de la MetaBrainz Foundation. Les écoutes ListenBrainz sont publiques sur votre profil
ListenBrainz. Nafyn conserve le jeton utilisateur que vous lui donnez (jamais votre mot de passe MusicBrainz)
jusqu'à ce que vous le déconnectiez ou supprimiez votre compte Nafyn.

**La Rich Presence Discord en est une autre**, et seulement si vous connectez vous-même votre compte Discord
(Paramètres -> Profil) avec l'historique d'écoute activé : le titre, l'artiste, l'album et la pochette du titre que
vous écoutez, ainsi que le moment où il a commencé, sont envoyés à Discord pendant la lecture, et visibles par toute
personne qui peut voir votre statut Discord. La politique de confidentialité de Discord s'y applique. Plus rien n'est
envoyé dès que vous mettez en pause, désactivez l'historique d'écoute, déconnectez Discord ou supprimez votre compte
Nafyn ; la déconnexion retire aussi l'autorisation donnée à Nafyn sur Discord. Cette autorisation couvre plus que ce
que Nafyn utilise, y compris votre liste d'amis, que Nafyn ne lit jamais.

**Les notifications font exception** au « jamais votre nom d'utilisateur », puisque prévenir quelqu'un d'une
demande est tout leur intérêt :

- **Les webhooks** (Discord, Slack, ntfy, Gotify ou un autre service choisi par le propriétaire du webhook)
  reçoivent le titre, l'artiste et la pochette du média concerné, ainsi que le nom affiché de l'auteur de la
  demande. Vos propres webhooks ne reçoivent que les notifications qui vous sont destinées. Les webhooks
  configurés par l'opérateur pour toute l'instance reçoivent toutes les demandes de téléchargement - y compris
  votre nom lorsque vous en faites une.
- **Le service Apple Push Notification** achemine les notifications vers les appareils Apple que vous avez
  enregistrés via l'app Nafyn ; Apple agit en sous-traitant pour cet acheminement. Si vous gérez les demandes,
  vos appareils sont informés des demandes des autres, noms affichés compris.

## Vos droits

Le RGPD vous permet, à tout moment et sans avoir à vous justifier :

- **De voir tout ce qui est détenu à votre sujet** (art. 15).
- **De le récupérer dans un fichier exploitable ailleurs** (art. 20).
- **De corriger ce qui est inexact** (art. 16).
- **De faire supprimer définitivement votre compte et ses données** (art. 17).
- **De retirer votre consentement à l'historique d'écoute**, ce qui arrête l'enregistrement immédiatement
  (art. 7(3)).
- **De vous opposer au traitement ou de le limiter** (art. 18, 21).

L'accès, la portabilité, le consentement à l'historique d'écoute et la suppression du compte se font sans
intermédiaire, dans **Paramètres → Confidentialité et sécurité**.

Si l'opérateur de cette instance ne donne pas suite à une demande, vous pouvez saisir l'autorité de
protection des données de votre pays (en France, la CNIL).

## Sécurité

Les mots de passe sont stockés sous forme de hash bcrypt, les secrets à deux facteurs sont chiffrés. Les sessions
sont des jetons signés, révocables individuellement ; quelqu'un qui tient un appareil où vous êtes encore connecté
peut y choisir un nouveau mot de passe : déconnectez les appareils perdus. Le fait que cette instance soit joignable en HTTPS, qui a accès à sa base de données et
comment elle est sauvegardée dépendent entièrement de son opérateur : demandez-lui si vous avez besoin de le
savoir.

Une exception à connaître : les jetons d'API pour les applications Subsonic sont stockés en clair, car
l'authentification du protocole Subsonic l'exige. Traitez-en un comme un mot de passe et révoquez-le si un
appareil est perdu.
