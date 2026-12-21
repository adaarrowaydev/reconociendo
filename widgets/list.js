// The Wix "Embed HTML" widgets that show the scraped data. Used by data-check.js and page-check.js.
// Wix gives a widget a NEW address each time its code is pasted again in the editor, and the OLD
// address keeps answering, so page-check.js reads the address from the live page and fails when it
// differs from `embed` here. After a re-paste: copy the new address here and save the new code in
// `repoCopy` (data-check.js warns when the two differ).
module.exports = [
    {
        page: 'https://www.buceogalapagos.com/liveaboards',
        embed: 'https://www-buceogalapagos-com.filesusr.com/html/1a4f34_a1a0dfaefc1298911d9c830b5beba80d.html',
        data: 'reconocido-data.json',
        repoCopy: 'widgets/buceogalapagos-liveaboards.html',
        minCards: 50,
    },
    {
        page: 'https://www.buceogalapagos.com/otros-destinos',
        embed: 'https://www-buceogalapagos-com.filesusr.com/html/1a4f34_ed75300716b385d4ac4a689bc7acb8e5.html',
        data: 'emperor-data.json',
        repoCopy: 'widgets/buceogalapagos-otros-destinos.html',
        minCards: 50,
    },
    {
        page: 'https://www.viajespiqueroazul.com/viajes-de-buceo',
        embed: 'https://www-viajespiqueroazul-com.filesusr.com/html/1a4f34_42affe40d588aa9bc7c6850406850f47.html',
        data: 'emperor-data.json',
        repoCopy: 'widgets/viajespiqueroazul-viajes-de-buceo.html',
        minCards: 3, // shows the first 6 (3 on a phone) and links to otros-destinos for the rest
    },
];
