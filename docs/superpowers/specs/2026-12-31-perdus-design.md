# « Perdus ! » — conception

**But.** Un jeu original de devinette de lieux, entre amis, avec de vraies rues où l'on se déplace, sans abonnement
et sans retomber sur les mêmes endroits. Nom, règles de points, interface et code propres au site.

**Décidé avec l'utilisateur.** Google Street View (compte de facturation accepté), avec un plafond bloquant ; déplacement libre.

**Approches.**
- Google Street View (retenu) : images homogènes, déplacement fluide, quota mensuel gratuit, carte bancaire requise.
- Mapillary : sans carte, mais déplacement irrégulier selon les contributeurs.
- Google Maps Embed : gratuit, mais interface non maîtrisée.

**Règles.**
- Manche : même lieu pour tous, un repère par joueur. Le premier qui valide raccourcit le temps des autres.
- Points : 850 selon la distance (échelle adaptée à la zone) + 150 si le pays est bon.
- « Aux points » : total sur N manches. « Survie » : 1 000 d'énergie, chaque camp perd l'écart avec le meilleur, de plus en plus.
- Équipes (option) : le meilleur repère du camp compte.
- Déplacement : libre, sur place, image fixe.

**Tirage.** Région, puis pays, puis habitat (ville, bourg, campagne), puis le candidat le plus éloigné des lieux déjà vus.
L'historique est commun au site et enregistré sur disque. Un panorama joué n'est pas repris tant qu'il y figure.

**Contraintes.**
- La position n'est envoyée qu'à la fin de la manche (seul l'identifiant du panorama part avant).
- La carte est aussi une carte Google : les conditions de Google interdisent Street View à côté d'une autre carte.
- Compteur mensuel volontairement pessimiste (1 par page ouverte + 1 par joueur et par manche), en plus du quota côté Google.
- Mentions Google toujours visibles.

**Hors périmètre.** Comptes, classement mondial, matchmaking public.
