'use strict';

/*
 * Pays où Street View est assez présent pour y jouer, rangés par région de tirage.
 * Format : CODE:numéro ISO:poids. Le poids reflète la taille et la variété, pas le nombre d'images.
 * Un numéro 0 = pas de contour séparé dans Natural Earth (territoire rattaché à « owner »).
 */
const REGIONS = {
  europeOuest: { zone: 'europe', weight: 1, countries: 'FR:250:3 DE:276:2.5 BE:56:1 NL:528:1.2 LU:442:.4 CH:756:1.2 AT:40:1.2 GB:826:2.8 IE:372:1.4' },
  europeNord: { zone: 'europe', weight: 0.8, countries: 'SE:752:2 NO:578:2 FI:246:1.8 DK:208:1.1 IS:352:1.2 FO:234:.4 EE:233:1 LV:428:1 LT:440:1' },
  europeSud: { zone: 'europe', weight: 1, countries: 'ES:724:2.6 PT:620:1.5 IT:380:2.6 GR:300:1.7 MT:470:.4 HR:191:1.1 SI:705:.8 AL:8:.9 ME:499:.7 MK:807:.8 CY:196:.6 AD:20:.3' },
  europeEst: { zone: 'europe', weight: 1, countries: 'PL:616:2 CZ:203:1.2 SK:703:1 HU:348:1.2 RO:642:1.7 BG:100:1.3 RS:688:1.1 UA:804:1.7 RU:643:2.8 TR:792:2.2' },
  ameriqueNord: { zone: 'ameriques', weight: 1.4, countries: 'US:840:4 CA:124:2.6 MX:484:2.6 GL:304:.3' },
  ameriqueCentrale: { zone: 'ameriques', weight: 0.7, countries: 'GT:320:1.2 CR:188:1 PA:591:1 DO:214:1 PR:630:.8 CW:531:.3' },
  ameriqueSud: { zone: 'ameriques', weight: 1.3, countries: 'BR:76:3 AR:32:2.6 CL:152:2 PE:604:1.8 CO:170:1.8 BO:68:1.4 EC:218:1.3 UY:858:1.1 PY:600:.9' },
  afriqueOuest: { zone: 'afrique', weight: 0.8, countries: 'SN:686:1.3 GH:288:1.3 NG:566:1.6' },
  afriqueEstSud: { zone: 'afrique', weight: 1.1, countries: 'ZA:710:2.4 BW:72:1.2 LS:426:.7 SZ:748:.6 KE:404:1.5 UG:800:1 RW:646:.7 MG:450:.4 RE:0:.5 NA:516:1' },
  mediterraneeOrient: { zone: 'moyenOrient', weight: 0.8, countries: 'TN:788:1.2 IL:376:.9 JO:400:1 AE:784:1 QA:634:.5 OM:512:.8 LB:422:.4' },
  asieSud: { zone: 'asie', weight: 0.9, countries: 'IN:356:2.6 BD:50:1.2 LK:144:1.2 BT:64:.6 NP:524:.5' },
  asieSudEst: { zone: 'asie', weight: 1.2, countries: 'TH:764:2 MY:458:1.5 ID:360:2.4 PH:608:1.8 KH:116:1.2 VN:704:1.3 LA:418:.9 SG:702:.4' },
  asieEst: { zone: 'asie', weight: 1.1, countries: 'JP:392:3 KR:410:1.4 TW:158:1.4 HK:344:.4 MO:446:.15' },
  asieCentrale: { zone: 'asie', weight: 0.7, countries: 'MN:496:1.2 KG:417:1 KZ:398:1.4' },
  oceanie: { zone: 'oceanie', weight: 1.1, countries: 'AU:36:3 NZ:554:2 GU:316:.2 AS:16:.15 MP:580:.15' }
};

/** Zones proposées dans les réglages. scaleKm : à cette distance, il reste environ 37 % des points de distance. */
const ZONES = {
  monde: { label: 'Monde entier', scaleKm: 2000 },
  europe: { label: 'Europe', scaleKm: 750 },
  ameriques: { label: 'Amériques', scaleKm: 1500 },
  asie: { label: 'Asie', scaleKm: 1300 },
  afrique: { label: 'Afrique', scaleKm: 1300 },
  oceanie: { label: 'Océanie', scaleKm: 900 }
};

const OWNER = { RE: 'FR' };

module.exports = { REGIONS, ZONES, OWNER };
