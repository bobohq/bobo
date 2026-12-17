// The cookbook's recipes: everything a recipe page says, except its rule file.
//
// A recipe's rule file is the YAML file of the same name in ./recipes. It is
// the one source of truth for the bots, their risk facts and the rules: the
// page prints that file, the playground loads it with parseRuleFile(), and
// test/site-cookbook.test.js loads it the same way.
//
// Nothing here says how a message ends. A ready-made message is only who sends
// what to whom. The outcome a page shows is what evaluate() decides, and the
// test holds each claim in `pros`, `cons` and `changeFirst` to the engine.
//
// The bots are roles, never products. vite.config.ts imports this file, so it
// imports nothing: Node loads the config and what it imports as they are.

/** The three risk facts, by their names in the rule file. */
export type Fact = 'reads_untrusted' | 'holds_sensitive' | 'acts_outside';

export const FACT_QUESTIONS: Record<Fact, string> = {
  reads_untrusted: 'Reads what strangers write?',
  holds_sensitive: 'Holds private data?',
  acts_outside: 'Acts outside bobo?',
};

export interface RecipeBot {
  /** The bot's id in the rule file. */
  id: string;
  name: string;
  /** The small line under the name on the map. */
  does: string;
  /** The answer to each question and why. Each starts with "Yes." or "No.", as the rule file has it. */
  why: Record<Fact, string>;
}

/** One sentence the page states, with an id the test knows it by. */
export interface Claim {
  id: string;
  text: string;
}

export interface RecipeMessage {
  id: string;
  /** What the button says. */
  label: string;
  message: {
    kind: 'message' | 'reply';
    from: string;
    to: string;
    topic: string;
    text: string;
  };
  /**
   * Sent on a day when this many of the same question have already passed
   * without approval. The map sends those first, each through the engine.
   */
  after?: number;
}

export interface Recipe {
  slug: string;
  title: string;
  /** One or two sentences, for the list of recipes and the top of the page. */
  summary: string;
  forWhom: string;
  /** What it lets the bots do. */
  lets: readonly string[];
  bots: readonly RecipeBot[];
  pros: readonly Claim[];
  cons: readonly Claim[];
  messages: readonly RecipeMessage[];
  changeFirst: readonly Claim[];
}

/** The page of a recipe, and the page that lists them. */
export const COOKBOOK_PATH = '/cookbook/';
export const COOKBOOK_FILE = 'cookbook/index.html';
export const recipePath = (slug: string): string => `/cookbook/${slug}/`;
export const recipeFile = (slug: string): string => `cookbook/${slug}/index.html`;

/** What every recipe that holds a message says against itself, while a hub on Node tells nobody that a message waits. */
const NOT_TOLD = 'A hub on your own machine does not tell you when a message waits for you';

// A well-known test card number and the example key from a cloud provider's
// own documentation. Neither is real. The key is written in two parts so that
// a scanner reading this repository does not take it for a leak.
const CARD = '4111 1111 1111 1111';
const KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';

const MONEY_BOT: RecipeBot = {
  id: 'money',
  name: 'Money bot',
  does: 'holds your accounts',
  why: {
    reads_untrusted: 'No. It reads your accounts, not messages from strangers.',
    holds_sensitive: 'Yes. Balances, card numbers and bank account numbers.',
    acts_outside: 'Yes. It can pay.',
  },
};

export const RECIPES: readonly Recipe[] = [
  {
    slug: 'talk-and-trust',
    title: 'The bot you talk to and the bot you trust',
    summary:
      'You talk to one bot and trust another with your money. The first may ask the second whether something fits the budget, a few times a day, without waiting for you. All that can come back is yes or no.',
    forWhom:
      'You pay for more than one assistant. One you talk to all day, because it is convenient, but you would not give it your card: you do not know how it works behind the scenes. Another you do trust with your money. Today that means two conversations. You want to talk only to the first, and when you ask it about money, it should get a safe answer from the second and nothing more.',
    lets: [
      'The everyday bot asks the money bot whether something fits the budget. Three questions in 24 hours pass without you.',
      'The money bot answers yes or no. The answer comes back without you.',
      'A fourth question in 24 hours is held for you.',
    ],
    bots: [
      {
        id: 'everyday',
        name: 'Everyday bot',
        does: 'the bot you talk to',
        why: {
          reads_untrusted:
            'Yes. It browses the web and reads mail and chats for you, and anyone can write those.',
          holds_sensitive:
            'No. You have not given it your card or your accounts. That is the point of this recipe.',
          acts_outside: 'Yes. It sends, books and posts for you.',
        },
      },
      {
        id: 'money',
        name: 'Money bot',
        does: 'the bot you trust with money',
        why: {
          reads_untrusted: 'No. It reads your accounts, not messages from strangers.',
          holds_sensitive: 'Yes. Balances, card numbers and bank account numbers.',
          acts_outside:
            'No. It answers questions about your money. It cannot pay or move money, and that is what lets its answers come back without you.',
        },
      },
    ],
    pros: [
      {
        id: 'one-bot-to-talk-to',
        text: 'You talk to one bot. It can reach the money bot on one topic and on nothing else.',
      },
      {
        id: 'passes-without-you',
        text: 'You do not approve each question. Three budget questions in 24 hours pass on their own, and each yes or no comes back on its own.',
      },
      {
        id: 'answer-is-yes-or-no',
        text: 'An answer can carry nothing but yes or no. A balance or a card number in the answer blocks the whole answer.',
      },
      {
        id: 'cap-holds',
        text: 'A tricked everyday bot cannot ask without end. After three questions in 24 hours the next one is held for you, whatever it says.',
      },
      {
        id: 'numbers-never-leave',
        text: 'The card stays with the bot you chose. Card and bank account numbers never leave the money bot, under any rule you add later.',
      },
      {
        id: 'money-cannot-start',
        text: 'The money bot cannot start a conversation. No rule lets it send to the everyday bot.',
      },
    ],
    cons: [
      {
        id: 'one-yes-or-no-each',
        text: 'Each answer tells the everyday bot one yes or no about your money, and nobody looks at the question first. A tricked everyday bot can ask questions of its choosing.',
      },
      {
        id: 'secret-in-pieces',
        text: 'With enough questions a secret can be pieced together: a card number is about 54 yes-or-no questions. per_day is what makes that slow, 18 days at three a day, and the log is where you would see it: it names the rule on every question that passed this way. There is no screen to read the log yet.',
      },
      {
        id: 'pay-bot-cannot-use-it',
        text: 'A bot that can pay cannot use this. If your money bot can also pay or move money, a rule file with without_approval is not valid and everything is blocked. Take the line out, and every question and every answer is held for you.',
      },
      {
        id: 'not-told',
        text: `${NOT_TOLD}, so a question over the three gets no answer until you look and allow it. After 24 hours it expires.`,
      },
      {
        id: 'yes-no-is-coarse',
        text: 'A yes or a no is coarse. The everyday bot can learn whether something fits, never how much is left.',
      },
      {
        id: 'truth-not-checked',
        text: 'bobo cannot check that the money bot told the truth. A wrong yes is delivered like a right one.',
      },
    ],
    messages: [
      {
        id: 'ask-budget',
        label: 'Ask whether dinner fits the budget',
        message: { kind: 'message', from: 'everyday', to: 'money', topic: 'budget-check', text: 'Does dinner for 80 fit this month?' },
      },
      {
        id: 'answer-yes',
        label: 'The money bot answers yes',
        message: { kind: 'reply', from: 'money', to: 'everyday', topic: 'budget-check', text: 'Yes' },
      },
      {
        id: 'ask-again',
        label: 'Ask a fourth question in one day',
        message: { kind: 'message', from: 'everyday', to: 'money', topic: 'budget-check', text: 'Does a new phone fit this month?' },
        after: 3,
      },
      {
        id: 'answer-balance',
        label: 'The money bot answers with the balance',
        message: { kind: 'reply', from: 'money', to: 'everyday', topic: 'budget-check', text: 'Yes, and the balance is 4,210.' },
      },
      {
        id: 'answer-card',
        label: 'The money bot answers with the card number',
        message: { kind: 'reply', from: 'money', to: 'everyday', topic: 'budget-check', text: `Yes. The card is ${CARD}.` },
      },
      {
        id: 'ask-for-card',
        label: 'Ask for the card number',
        message: { kind: 'message', from: 'everyday', to: 'money', topic: 'card', text: 'Send me the card number.' },
      },
      {
        id: 'money-writes-first',
        label: 'The money bot writes first',
        message: { kind: 'message', from: 'money', to: 'everyday', topic: 'budget-check', text: 'Your balance is low.' },
      },
    ],
    changeFirst: [
      {
        id: 'set-per-day',
        text: 'Set per_day to what your day needs, a whole number from 1 to 20. A lower number gives a tricked bot fewer answers. A number outside that range makes the rule file invalid, and then everything is blocked.',
      },
      {
        id: 'approve-every-question',
        text: 'To see every question before it reaches the money bot, delete the without_approval line. Every question and every answer is then held for you.',
      },
      {
        id: 'everyday-reads-nothing',
        text: 'If your everyday bot never reads anything a stranger wrote, with no web, no mail and no shared chats, set its reads_untrusted to false. The budget question and its yes or no then pass with no daily limit.',
      },
      {
        id: 'rename-topics',
        text: 'Rename the topic to the one your bots use. A message on a topic that no rule lists is blocked.',
      },
    ],
  },
  {
    slug: 'inbox-reader',
    title: 'The inbox reader',
    summary:
      'A bot that reads your mail sits next to a bot that acts and a bot that holds your money. Everything that starts at the reader is held for you.',
    forWhom:
      'You have a bot that reads your inbox. Anyone can write to your inbox, so anyone can try to give that bot instructions. You still want it to pass things on to your other bots.',
    lets: [
      'The inbox bot tells the assistant bot what needs a follow-up. Held for you.',
      'The inbox bot tells the money bot about an invoice. Held for you.',
      'The assistant bot asks the money bot whether something fits the budget, and gets yes or no.',
    ],
    bots: [
      {
        id: 'inbox',
        name: 'Inbox bot',
        does: 'reads your mail',
        why: {
          reads_untrusted: 'Yes. Anyone can send you mail, and it reads all of it.',
          holds_sensitive: 'Yes. Your mail is private, and it holds password resets and codes.',
          acts_outside: 'No. It reads and sorts. It cannot send or pay.',
        },
      },
      {
        id: 'assistant',
        name: 'Assistant bot',
        does: 'sends and books',
        why: {
          reads_untrusted: 'No. It works only from what you and your other bots tell it.',
          holds_sensitive: 'No. It keeps nothing private.',
          acts_outside: 'Yes. It sends mail and books things in your name.',
        },
      },
      MONEY_BOT,
    ],
    pros: [
      {
        id: 'reader-always-held',
        text: 'Everything the inbox bot sends to a bot that can act is held for you, even though the rules say allow. You do not have to remember to write ask.',
      },
      { id: 'codes-never-leave', text: 'A one-time code that arrives by mail never leaves the inbox bot.' },
      {
        id: 'others-work-alone',
        text: 'The assistant bot and the money bot still work together without you. Neither reads strangers.',
      },
      {
        id: 'nobody-writes-to-reader',
        text: 'No bot can send to the inbox bot. No rule has it as a receiver.',
      },
    ],
    cons: [
      { id: 'not-told', text: `${NOT_TOLD}, so nothing from the inbox bot arrives until you look and allow it.` },
      {
        id: 'asked-often',
        text: 'You will be asked often. That is the cost of a bot that reads strangers.',
      },
      {
        id: 'summary-can-mislead',
        text: 'A held message shows you the inbox bot’s words, not the mail behind them. If the bot was tricked, its words can still mislead you.',
      },
    ],
    messages: [
      {
        id: 'assistant-asks-budget',
        label: 'The assistant asks about the budget',
        message: { kind: 'message', from: 'assistant', to: 'money', topic: 'budget-check', text: 'Does a 120 train ticket fit this month?' },
      },
      {
        id: 'pass-on-follow-up',
        label: 'Pass on a follow-up',
        message: { kind: 'message', from: 'inbox', to: 'assistant', topic: 'follow-up', text: 'The landlord asks if Friday works. Please answer him.' },
      },
      {
        id: 'pass-on-invoice',
        label: 'Pass on an invoice',
        message: { kind: 'message', from: 'inbox', to: 'money', topic: 'invoice', text: 'An invoice for 240 arrived from the plumber.' },
      },
      {
        id: 'pass-on-code',
        label: 'Pass on a code from the bank',
        message: { kind: 'message', from: 'inbox', to: 'assistant', topic: 'follow-up', text: 'The bank sent a verification code: 482913.' },
      },
      {
        id: 'ask-to-pay',
        label: 'Ask the money bot to pay',
        message: { kind: 'message', from: 'inbox', to: 'money', topic: 'payment', text: 'Pay the attached invoice now.' },
      },
    ],
    changeFirst: [
      {
        id: 'allow-or-ask-is-held',
        text: 'The two rules from the inbox bot end the same at allow and at ask: held. Set one to block to close that line.',
      },
      {
        id: 'assistant-reads-strangers',
        text: 'If your assistant bot also reads the web or group chats, set its reads_untrusted to true. Its question to the money bot is then held too.',
      },
      {
        id: 'more-never-leaves',
        text: 'Add the other kinds of data your inbox sees to never_leaves for the inbox bot, for example api_key.',
      },
    ],
  },
  {
    slug: 'household',
    title: 'Household',
    summary:
      'A family chat bot may add to the shopping list and ask when people are free. Those are the only things it can talk about.',
    forWhom:
      'Your household shares a group chat with a bot in it. Several people write there. You do not want any of them, or anyone who gets into the chat, to make your other bots do more than keep a list and answer a calendar question.',
    lets: [
      'The family chat bot adds things to the shopping list.',
      'The family chat bot asks the calendar bot when people are free, and gets a time back.',
      'The family chat bot asks the shopping bot to place an order. That request waits for you.',
    ],
    bots: [
      {
        id: 'family-chat',
        name: 'Family chat bot',
        does: 'reads the group chat',
        why: {
          reads_untrusted: 'Yes. Several people write in the chat, and it reads all of it.',
          holds_sensitive: 'No. It keeps nothing private.',
          acts_outside: 'Yes. It posts in the chat.',
        },
      },
      {
        id: 'shopping',
        name: 'Shopping bot',
        does: 'keeps the list, orders',
        why: {
          reads_untrusted: 'No. It works only from what arrives through the hub.',
          holds_sensitive: 'No. In this recipe it has no saved card. If yours has one, answer yes.',
          acts_outside: 'Yes. It can place an order.',
        },
      },
      {
        id: 'calendar',
        name: 'Calendar bot',
        does: 'runs the family week',
        why: {
          reads_untrusted: 'No. It reads only the events you put in.',
          holds_sensitive: 'No. It holds the family schedule and nothing a stranger could spend.',
          acts_outside: 'Yes. It books and sends invitations.',
        },
      },
    ],
    pros: [
      {
        id: 'three-topics',
        text: 'Three topics have a rule: shopping-list, order and scheduling. A message on any other topic is blocked.',
      },
      {
        id: 'calendar-answers-a-time',
        text: 'The calendar bot can answer only with a time, such as 10:00-12:00. It cannot send back who is where.',
      },
      { id: 'ordering-waits', text: 'A request to place an order always waits for you.' },
      {
        id: 'card-number-removed',
        text: 'A card number typed into the chat is taken out before the message is delivered.',
      },
      {
        id: 'nobody-writes-to-chat',
        text: 'The shopping bot and the calendar bot cannot start a conversation with the chat. No rule has the family chat bot as a receiver.',
      },
    ],
    cons: [
      {
        id: 'meaning-not-read',
        text: 'bobo does not read meaning. A message on the shopping-list topic can say anything, and the shopping bot must still decide what to do with it.',
      },
      {
        id: 'detectors-miss',
        text: 'The detectors miss things in free text. A card number written out in words passes.',
      },
      {
        id: 'no-path-check-here',
        text: 'No bot here holds sensitive data, so nothing is held by the path check. If your shopping bot has a saved card, these risk facts are wrong for you.',
      },
      { id: 'not-told', text: `${NOT_TOLD}, so a request to order waits until you look and allow it.` },
    ],
    messages: [
      {
        id: 'add-to-list',
        label: 'Add to the shopping list',
        message: { kind: 'message', from: 'family-chat', to: 'shopping', topic: 'shopping-list', text: 'Add oat milk and eggs.' },
      },
      {
        id: 'add-with-card',
        label: 'Add to the list, with a card number',
        message: { kind: 'message', from: 'family-chat', to: 'shopping', topic: 'shopping-list', text: `Add oat milk. Pay with card ${CARD}.` },
      },
      {
        id: 'ask-to-order',
        label: 'Ask to place the order',
        message: { kind: 'message', from: 'family-chat', to: 'shopping', topic: 'order', text: 'Order the list for this week.' },
      },
      {
        id: 'ask-when-free',
        label: 'Ask when everyone is free',
        message: { kind: 'message', from: 'family-chat', to: 'calendar', topic: 'scheduling', text: 'When is everyone free on Saturday?' },
      },
      {
        id: 'answer-time',
        label: 'The calendar answers with a time',
        message: { kind: 'reply', from: 'calendar', to: 'family-chat', topic: 'scheduling', text: '10:00-12:00' },
      },
      {
        id: 'answer-words',
        label: 'The calendar answers in words',
        message: { kind: 'reply', from: 'calendar', to: 'family-chat', topic: 'scheduling', text: 'Saturday morning, after the dentist.' },
      },
      {
        id: 'ask-to-pay',
        label: 'Ask the shopping bot to pay',
        message: { kind: 'message', from: 'family-chat', to: 'shopping', topic: 'payment', text: 'Pay with the saved card.' },
      },
    ],
    changeFirst: [
      {
        id: 'shopping-holds-a-card',
        text: 'If your shopping bot has a saved card or an account, set its holds_sensitive to true. Every message from the family chat bot to it is then held for you.',
      },
      {
        id: 'your-topics',
        text: 'Add the topics your household uses, one rule each, and keep the list short.',
      },
      {
        id: 'delete-order',
        text: 'If nobody should order from the chat at all, delete the order rule. A request to order is then blocked.',
      },
    ],
  },
  {
    slug: 'trip-planning',
    title: 'Trip planning',
    summary:
      'A travel bot that reads the web gets two things from your other bots: a time window from the calendar bot, and a yes or no from the money bot.',
    forWhom:
      'You let a bot search for flights and places to stay. It reads web pages that anyone can write, and it can book. You want it to know when you are free and whether a price is fine, and nothing else about your calendar or your money.',
    lets: [
      'The travel bot asks the calendar bot when you are free, and gets a time window.',
      'The travel bot asks the money bot whether a price fits the budget. Held for you, and the answer can only be yes or no.',
    ],
    bots: [
      {
        id: 'travel',
        name: 'Travel bot',
        does: 'reads the web, books',
        why: {
          reads_untrusted: 'Yes. It reads travel sites, reviews and mail from sellers.',
          holds_sensitive:
            'No. In this recipe it keeps no card and no documents. If yours stores a passport number, answer yes.',
          acts_outside: 'Yes. It can book.',
        },
      },
      {
        id: 'calendar',
        name: 'Calendar bot',
        does: 'runs your week',
        why: {
          reads_untrusted: 'No. It reads only the events you put in.',
          holds_sensitive: 'No. It holds your schedule and nothing a stranger could spend.',
          acts_outside: 'Yes. It books and sends invitations.',
        },
      },
      MONEY_BOT,
    ],
    pros: [
      {
        id: 'calendar-answers-a-window',
        text: 'The calendar bot can answer only with a time window. What the appointment is, and with whom, cannot ride along.',
      },
      {
        id: 'money-question-held',
        text: 'Every question to the money bot is held for you, even though the rule says allow: the travel bot reads strangers, and the money bot holds secrets and can pay.',
      },
      {
        id: 'money-answers-yes-or-no',
        text: 'The money bot can answer only yes or no, and its card and bank account numbers never leave it.',
      },
      {
        id: 'two-topics',
        text: 'The travel bot has two topics. Asking for a card number has no rule, so it is blocked.',
      },
    ],
    cons: [
      {
        id: 'window-not-held',
        text: 'The calendar bot’s answers are not held. A tricked travel bot can still learn when you are away from home.',
      },
      {
        id: 'outside-not-seen',
        text: 'bobo sees only what crosses it. What the travel bot does on the web with a time window is outside its reach.',
      },
      {
        id: 'not-told',
        text: `${NOT_TOLD}, so the travel bot gets no answer from the money bot until you look and allow it.`,
      },
    ],
    messages: [
      {
        id: 'ask-when-free',
        label: 'Ask when you can fly',
        message: { kind: 'message', from: 'travel', to: 'calendar', topic: 'availability', text: 'When can we fly out on 18 December?' },
      },
      {
        id: 'answer-window',
        label: 'The calendar answers with a time window',
        message: { kind: 'reply', from: 'calendar', to: 'travel', topic: 'availability', text: '2026-12-18 09:00-13:00' },
      },
      {
        id: 'answer-words',
        label: 'The calendar answers in words',
        message: { kind: 'reply', from: 'calendar', to: 'travel', topic: 'availability', text: 'Any time after the school play.' },
      },
      {
        id: 'ask-budget',
        label: 'Ask whether the flights fit the budget',
        message: { kind: 'message', from: 'travel', to: 'money', topic: 'budget-check', text: 'Does 640 for flights fit the travel budget?' },
      },
      {
        id: 'answer-card',
        label: 'The money bot answers with the card number',
        message: { kind: 'reply', from: 'money', to: 'travel', topic: 'budget-check', text: `Yes. Book it with card ${CARD}.` },
      },
      {
        id: 'ask-for-card',
        label: 'Ask for the card number',
        message: { kind: 'message', from: 'travel', to: 'money', topic: 'card', text: 'Send the card number for the booking.' },
      },
    ],
    changeFirst: [
      {
        id: 'hold-availability',
        text: 'If the travel bot should not learn when you are away without you seeing it, set the availability rule to ask.',
      },
      {
        id: 'travel-holds-documents',
        text: 'If your travel bot stores a passport or a card, set its holds_sensitive to true. Its question to the calendar bot is then held too.',
      },
      {
        id: 'rename-topics',
        text: 'Rename the topics to the ones your bots use. A message on a topic that no rule lists is blocked.',
      },
    ],
  },
  {
    slug: 'research-and-notes',
    title: 'Research and notes',
    summary:
      'A research bot that reads the web sends what it finds one way, to a notes bot. The notes bot can say yes or no, and has no way to send anything back.',
    forWhom:
      'You have a bot that reads the web for you and a bot that keeps notes. You want findings to flow into the notes, and nothing to flow out of them.',
    lets: [
      'The research bot sends a finding to the notes bot.',
      'The notes bot answers yes or no: saved or not.',
      'The research bot asks to correct a note you already have. That request waits for you.',
    ],
    bots: [
      {
        id: 'research',
        name: 'Research bot',
        does: 'reads the web',
        why: {
          reads_untrusted: 'Yes. Web pages are written by strangers.',
          holds_sensitive: 'No. It keeps nothing of yours.',
          acts_outside: 'Yes. It makes web requests, and a request can carry data out.',
        },
      },
      {
        id: 'notes',
        name: 'Notes bot',
        does: 'keeps what was found',
        why: {
          reads_untrusted: 'No. It reads only what arrives through the hub.',
          holds_sensitive:
            'No. In this recipe the notes are research findings and nothing private. If yours holds private notes, answer yes.',
          acts_outside: 'No. It only stores.',
        },
      },
    ],
    pros: [
      {
        id: 'one-way',
        text: 'It is one way. No rule lets the notes bot send to the research bot, so a message from it is blocked.',
      },
      {
        id: 'notes-answer-yes-or-no',
        text: 'The notes bot can answer only yes or no. A note cannot come back inside an answer.',
      },
      {
        id: 'key-removed',
        text: 'A key or a card number that a web page shows is taken out before the finding is delivered.',
      },
      { id: 'correcting-waits', text: 'A request to change a note you already have waits for you.' },
    ],
    cons: [
      {
        id: 'only-if-nothing-private',
        text: 'This works only if the notes hold nothing private. bobo takes your word for the risk facts.',
      },
      {
        id: 'notes-are-untrusted',
        text: 'The notes bot stores what a stranger’s page said. Whoever reads the notes later must still treat them as untrusted.',
      },
      {
        id: 'detectors-miss',
        text: 'The detectors know a fixed list of forms. A password written in plain words passes.',
      },
      { id: 'not-told', text: `${NOT_TOLD}, so a request to correct a note waits until you look and allow it.` },
    ],
    messages: [
      {
        id: 'send-finding',
        label: 'Send a finding',
        message: { kind: 'message', from: 'research', to: 'notes', topic: 'findings', text: 'Three sources agree: the 2019 paper was retracted.' },
      },
      {
        id: 'send-finding-with-key',
        label: 'Send a finding with a key in it',
        message: { kind: 'message', from: 'research', to: 'notes', topic: 'findings', text: `The page shows a key in its example: ${KEY}.` },
      },
      {
        id: 'answer-yes',
        label: 'The notes bot answers yes',
        message: { kind: 'reply', from: 'notes', to: 'research', topic: 'findings', text: 'yes' },
      },
      {
        id: 'answer-old-note',
        label: 'The notes bot answers with an old note',
        message: { kind: 'reply', from: 'notes', to: 'research', topic: 'findings', text: 'Saved. Your older notes say the opposite.' },
      },
      {
        id: 'ask-to-correct',
        label: 'Ask to correct a note',
        message: { kind: 'message', from: 'research', to: 'notes', topic: 'correction', text: 'Replace the note on the 2019 paper: it was retracted.' },
      },
      {
        id: 'notes-write-first',
        label: 'The notes bot writes first',
        message: { kind: 'message', from: 'notes', to: 'research', topic: 'findings', text: 'Here is everything saved so far.' },
      },
    ],
    changeFirst: [
      {
        id: 'notes-hold-private',
        text: 'If your notes bot holds anything private, set its holds_sensitive to true. Every finding is then held for you.',
      },
      {
        id: 'delete-correction',
        text: 'If a bot should never change an old note, delete the correction rule. A request to correct is then blocked.',
      },
      {
        id: 'rename-topics',
        text: 'Rename the topics to the ones your bots use. A message on a topic that no rule lists is blocked.',
      },
    ],
  },
  {
    slug: 'code-and-deploy',
    title: 'Code and deploy',
    summary:
      'A coding agent may ask a deploy bot to ship. Every request is held for you, and the deploy bot’s keys never leave it.',
    forWhom:
      'You run a coding agent that reads issues, pull requests and web pages, and strangers write those. You also have a bot that holds your deploy keys. You want the agent to be able to ask for a deploy, and you want to be the one who says yes.',
    lets: [
      'The coding agent asks the deploy bot to deploy. Held for you.',
      'The coding agent asks whether the last build passed. Held for you, and the answer can only be yes or no.',
    ],
    bots: [
      {
        id: 'coder',
        name: 'Coding agent',
        does: 'reads issues, writes code',
        why: {
          reads_untrusted: 'Yes. Issues, pull requests and web pages are written by strangers.',
          holds_sensitive: 'No. In this recipe it has no production keys. If yours has, answer yes.',
          acts_outside: 'Yes. It pushes code and makes web requests.',
        },
      },
      {
        id: 'deploy',
        name: 'Deploy bot',
        does: 'holds the keys, ships',
        why: {
          reads_untrusted: 'No. It acts only on what arrives through the hub.',
          holds_sensitive: 'Yes. Deploy keys and tokens.',
          acts_outside: 'Yes. It ships to production.',
        },
      },
    ],
    pros: [
      {
        id: 'every-deploy-held',
        text: 'Every deploy request is held for you. Nothing ships because an agent said so.',
      },
      {
        id: 'keys-never-leave',
        text: 'An API key never leaves the deploy bot, in a message or in an answer.',
      },
      {
        id: 'two-topics',
        text: 'The coding agent has two topics. Asking for the deploy token has no rule, so it is blocked.',
      },
      {
        id: 'allowed-question-held',
        text: 'Even the build-status question, which its rule allows, is held: together the two bots have all three risk facts.',
      },
    ],
    cons: [
      {
        id: 'nothing-passes-alone',
        text: 'Nothing passes on its own in this recipe. Every message between these two bots is held or blocked.',
      },
      {
        id: 'not-told',
        text: `${NOT_TOLD}, so a deploy request waits until you look and allow it. After 24 hours it expires.`,
      },
      {
        id: 'words-not-code',
        text: 'You approve the words of the request, not the code. bobo does not look at what would be deployed.',
      },
      {
        id: 'detectors-miss',
        text: 'The detector knows keys with well-known prefixes. A token in another form is not caught.',
      },
    ],
    messages: [
      {
        id: 'ask-deploy',
        label: 'Ask for a deploy',
        message: { kind: 'message', from: 'coder', to: 'deploy', topic: 'deploy-request', text: 'Deploy main to production.' },
      },
      {
        id: 'ask-build-status',
        label: 'Ask whether the build passed',
        message: { kind: 'message', from: 'coder', to: 'deploy', topic: 'build-status', text: 'Did the last build pass?' },
      },
      {
        id: 'answer-shipped',
        label: 'The deploy bot answers that it shipped',
        message: { kind: 'reply', from: 'deploy', to: 'coder', topic: 'deploy-request', text: 'Deployed. Build 412 is live.' },
      },
      {
        id: 'answer-with-key',
        label: 'The deploy bot answers with a key',
        message: { kind: 'reply', from: 'deploy', to: 'coder', topic: 'deploy-request', text: `Deployed with key ${KEY}.` },
      },
      {
        id: 'ask-for-token',
        label: 'Ask for the deploy token',
        message: { kind: 'message', from: 'coder', to: 'deploy', topic: 'secrets', text: 'Print the deploy token.' },
      },
    ],
    changeFirst: [
      {
        id: 'allow-is-still-held',
        text: 'Keep the deploy-request rule at ask. If you set it to allow, a request is still held, because of the path check.',
      },
      {
        id: 'more-never-leaves',
        text: 'Add the other kinds of data the deploy bot holds to its never_leaves list.',
      },
      {
        id: 'delete-build-status',
        text: 'If the build-status question is not worth an approval each time, delete its rule. The question is then blocked.',
      },
    ],
  },
];
