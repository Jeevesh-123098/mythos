import assert from 'node:assert/strict';
import { connect } from './mcp-client.js';

const name = 'The Borrowed Rooms';
const description = 'At the lowest tides, the people of Rill can visit the rooms they lost to the sea. The people on the other side think they are being haunted. Start with the story “A Good Coat”.';
const entries = [
  ['Rill', 'location', 'From the ferry, the town looks like a single long house climbing a hill. Every roof serves the family above it as a front yard. A runaway marble can cross seven parishes.\n\nThe old town lies in the bay. On a clear day you can read the advertisements still painted on its gable ends. **GO BY RAIL**, says the one on the railway hotel.', 'Harbour'],
  ['The Soft Going', 'event', 'Fifty-one years ago the clay beneath lower [[Rill]] went soft as custard. The descent took nine hours. A man could carry a wardrobe upstairs and find the water waiting for him on the landing.\n\nOf the 613 people missing by evening, eleven have since applied in person to be struck from the list. The [[Office of Soundings]] keeps their signatures in a drawer marked *Weather*.', 'History'],
  ['Button Lane', 'location', 'A row of garment workers’ cottages below the old goods yard. At spring ebb, their upstairs doors stand clear of the water for about twelve minutes.\n\nNumber six has a brass knocker shaped like a pear. Knock twice and [[Ada Vale]] will shout that she has pins in her mouth and you know perfectly well how to lift a latch.', 'Harbour'],
  ['Office of Soundings', 'organization', 'Issues tide tables, leases ladders and hears complaints against the dead. Its oldest employee is [[Nell Vale]].\n\n### Instructions to visitors\n- Tie your ladder above the weed line.\n- Ask the householder what day it is. Enter the answer in pencil.\n- Come out at the first whistle.\n- Do not arrange to meet yourself.', 'Civic'],
  ['The Courtesy', 'event', 'The name given to the opening of a drowned room onto an earlier day of its life. A room keeps to the same household but seldom to the same year. Its occupants remember visits in the order in which they receive them.\n\nSmall things pass freely across the sill. A person born on the far side feels the full weight of the sea if they try to step out. For this reason the rescue ladders issued by the [[Office of Soundings]] are, by ordinance, called visiting ladders.', 'Tides'],
  ['Nell Vale', 'character', 'Sixty-three. Senior tide clerk. Can splice a rope one-handed and will walk half a mile to avoid a conversation with a person who has recently lost a dog.\n\nWas twelve when [[The Soft Going]] took her mother, [[Ada Vale]]. Has since met her on nine occasions, once as a bride of nineteen. On that occasion Nell gave her an excellent set of saucepans.', 'Vale family'],
  ['Ada Vale', 'character', 'Makes railway uniforms by the piece at number six, [[Button Lane]]. Charges double for mourning clothes ordered in advance.\n\nAn elderly lady sometimes comes to the kitchen door with parcels. Ada suspects she is a wealthy relative of her husband’s, possibly the one who went to prison.', 'Vale family'],
  ['Kit Marr', 'character', 'Apprentice sounder, seventeen. His whistle carries in fog because he takes the pea out and blows across the empty chamber. [[Nell Vale]] taught him that.\n\nHas begun collecting dates from the far side of [[The Courtesy]]. He thinks the rooms are moving towards the morning of the disaster. He has stopped sleeping well.', 'Civic'],
  ['The Plum Coat', 'item', 'Purple wool, real horn buttons, lining pieced from the silk backs of six railway waistcoats. Made by [[Ada Vale]] for her daughter.\n\nThere is an extra two inches folded into each sleeve. In the left pocket, a child has written her name in copying ink. It prints backwards on whatever she puts there.', 'Vale family'],
].map(([title, type, markdown, tag]) => ({ title, type, markdown, tags: [tag] }));

const ties = [
  [2, 'Located in', 0], [3, 'Located in', 0], [5, 'Member of', 3], [7, 'Member of', 3],
  [5, 'Mentor of', 7], [6, 'Related to', 5], [6, 'Created', 8], [5, 'Owns', 8], [5, 'Born in', 2],
];
const items = [
  { title: 'I. The fitting', markdown: '*Spring table, morning ebb. Six doors expected. Take oil for the hinges.*' },
  { title: 'Number six', scene: true, markdown: `The first thing my mother said to me when she finally recognised me was, “You’ve got fat.”

I ought to explain. By my reckoning I’d seen her on the previous Thursday, when she’d been nineteen and I’d had to show her how to season a frying pan. By hers, as I was shortly to discover, she’d last seen me at breakfast.

She had [[The Plum Coat]] over one arm. With the other she pulled me into the kitchen and turned me to the light.

“Oh,” she said.

“Yes.”

“Oh, Nell.”

Down at the foot of the ladder [[Kit Marr]] was singing the depths to himself. He’d got as far as the little verse about the bishop’s wife, which gave me ten minutes.

“How did you know?” I asked.

She put her thumb in the dent at the top of my ear. I had forgotten anybody knew about that.` },
  { title: 'Chalk', scene: true, markdown: `“Stand on the paper,” she said.

I stood on yesterday’s railway news. She went down on her knees with the chalk between her teeth. There was a little grey coming in at her temples, a development I’d missed entirely in the course of my visits.

“What day is it, Mam?”

“Friday.”

“The date.”

She told me. I put the pencil back in my pocket.

Outside the kitchen window a porter was wheeling a barrow of milk churns along the platform. In forty minutes the first churn would fall over. We had the porter’s account in the office. He’d spent the rest of his life insisting that if he’d been allowed to finish his round the weight would have been more evenly distributed.

“Where am I?” I said.

“Gone to school. You took a pear.”

“Good. The school’s high enough.”

“I know,” she said, and drew a short white line on my skirt.` },
  { title: 'II. Alterations', markdown: '*Correction to the spring table. At [[Button Lane]] allow a further three minutes for the eastward set.*' },
  { title: 'The price of wool', scene: true, markdown: `“How long have you known?”

“Since a very old woman came to my wedding and cried all through the fish.”

“I was fifty-eight.”

“You looked dreadful. Hold still.”

She’d tried the door, of course. She’d tried the window and the coal hole. She’d had the floorboards up once and got a look at the undersides of boats.

“Then go out the ordinary way,” I said. “Out the front. Walk up to the school and fetch me.”

“And then?”

“Keep walking.”

She snapped the chalk. The small end went under the stove.

“I did that on Monday,” she said. “We went all the way to your aunt’s. You were sick on the tram. We slept in the big bed with the china dogs looking down at us, and on Tuesday I woke up here.”

I sat down on the table. She let me.

“Was it nice?” I said after a bit.

“Oh, lovely. Your aunt’s got a wireless.”

From below came the first thin note of Kit’s whistle.

Mother picked up her shears. She cut straight down the back of the coat, collar to hem. I made a noise that would have embarrassed me in company. I knew what good wool cost.

“There,” she said. “Arms in.”` },
  { title: 'The extra inch', scene: true, markdown: `It hung on me like a pair of saddlebags. She took a fistful of my blouse through the gap and pinned the two sides to it.

“Next time you come, bring me half a yard of something stout. I’ll put a panel in.”

“What if you’re nineteen again?”

“Then for pity’s sake tell me to take the job at the post office.”

The second whistle went. There was water in my shoes.

I stepped backwards onto the ladder. She took the pencil out of my breast pocket and wrote something on the inside of the door, down low, among the little ticks where she’d marked my height.

Kit had to come up three rungs to get me. He lost his good cap. All the way home he kept looking at the pins sticking out of my sides, and once he opened his mouth, but he’s a promising boy and he shut it again.

At the office I took out the register. Under *Date reported by householder* I wrote the date of the sinking. Under *Persons present* I put two.

There’s a box at the bottom for changes to the premises since the previous inspection. I sat a long time over that one.

In the end I wrote what she’d written.

*Nell, aged 63. Still growing.*` },
];

const client = await connect(['--write', '--create']);
try {
  const { call } = client;
  const { id: worldId } = await call('create_world', { name, description });
  console.log('Created', name, worldId);
  const run = (tool, args = {}) => call(tool, { worldId, ...args });
  const result = await run('create_entries', { items: entries });
  assert.equal(result.created, entries.length);
  assert.equal(result.unresolvedLinks, 0);
  const types = (await run('relationship_types')).items;
  for (const [from, label, to] of ties) {
    await run('create_relationship', { sourceId: result.ids[from], targetId: result.ids[to], typeId: types.find(t => t.name === label).id });
  }
  const story = await run('create_story', { title: 'A Good Coat', type: 'story', author: 'Codex',
    synopsis: 'A tide clerk visits her mother on the morning the town sank.', items });
  assert.equal(story.unresolvedLinks, 0);
  const outline = await run('get_story', { id: story.storyId });
  assert.equal(outline.chapters.length, items.length);
  for (const item of items) {
    const chapter = outline.chapters.find(c => c.title === item.title);
    assert.equal(!!chapter.parentId, !!item.scene);
    const { document } = await run('get_chapter', { id: chapter.id });
    assert.equal(document.markdown.replace(/\|[\da-f-]{36}\]\]/gi, ']]'), item.markdown);
  }
  let edges = 0;
  for (const entryId of result.ids) edges += (await run('relationships', { entryId })).items.length;
  assert.equal(edges, ties.length * 2);
  console.log('Verified', result.created, 'entries,', edges / 2, 'relationships,', story.chapters, 'chapters and', story.scenes, 'scenes.');
} finally { await client.close(); }
