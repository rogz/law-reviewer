// Demo content for the teaser video (tools/teaser-video.js). Written for the demo; every name is made up.
// Q: the two questions shown in full (with the stand-in AI's rubric and grading). MORE: more bank questions (short).
const Q = [
  {
    code: 'PIL-101', topic: 'Marriage',
    question: 'Rosa, a Filipina, and Kenji, a Japanese national, were married in Tokyo before a Japanese civil registrar, following Japanese law. '
      + 'They now live in Manila. Rosa\'s brother says the marriage is not valid in the Philippines because no Filipino priest or judge solemnized it. Is he correct? Explain.',
    guided: 'No, he is not correct. The marriage is valid in the Philippines.\n\nUnder Article 26 of the Family Code, a marriage solemnized outside the Philippines in accordance with the laws in force in the country where it was solemnized, '
      + 'and valid there as such, is also valid here (lex loci celebrationis), except those prohibited under Articles 35 (1), (4), (5) and (6), 36, 37 and 38.\n\n'
      + 'The marriage was celebrated in Japan before a Japanese civil registrar, following Japanese law, so it is valid there. None of the exceptions applies: '
      + 'both parties are of age, there is no prior marriage, and the marriage is not incestuous or void for reasons of public policy. A Filipino officer is not needed.\n\n'
      + 'Therefore the marriage of Rosa and Kenji is valid and recognized in the Philippines.',
    rubric: { conclusion: 'No; the marriage is valid in the Philippines.', alternatives: [], notes: '',
      key_points: [
        { part: 'answer', point: 'States that the brother is wrong: the marriage is valid in the Philippines', weight: 15 },
        { part: 'basis', point: 'Article 26 of the Family Code: valid where celebrated, valid here (lex loci celebrationis)', weight: 30 },
        { part: 'basis', point: 'Names the exceptions: Articles 35 (1), (4), (5), (6), 36, 37 and 38', weight: 15 },
        { part: 'application', point: 'Married in Japan following Japanese law, valid there; no exception applies; no Filipino officer needed', weight: 25 },
        { part: 'conclusion', point: 'Concludes the marriage is valid and recognized in the Philippines', weight: 15 },
      ] },
    answer: 'No, he is not correct. The marriage is valid.\n\nUnder Article 26 of the Family Code, a marriage valid where it was celebrated is also valid in the Philippines (lex loci celebrationis), '
      + 'except those void under Articles 35, 37 and 38.\n\nHere, Rosa and Kenji married in Tokyo before a Japanese civil registrar, following Japanese law. '
      + 'The marriage is valid in Japan, and none of the exceptions applies. A Filipino priest or judge is not needed.\n\nTherefore, the marriage is valid in the Philippines.',
    judged: [
      ['full', 'No, he is not correct. The marriage is valid.', 'You answered the question directly in your first sentence.'],
      ['full', 'Under Article 26 of the Family Code, a marriage valid where it was celebrated…', 'Correct legal basis, with the principle named.'],
      ['partial', 'except those void under Articles 35, 37 and 38', 'You named most exceptions, but not Article 35 (1), (4), (5), (6) exactly or Article 36.'],
      ['full', 'married in Tokyo before a Japanese civil registrar, following Japanese law', 'You applied the rule to the facts, including why no Filipino officer is needed.'],
      ['full', 'Therefore, the marriage is valid in the Philippines.', 'Clear conclusion.'],
    ],
    feedback: 'A well-organized answer that follows ALAC. Your answer and legal basis are on point. To get full marks, list the exceptions exactly: Article 35 (1), (4), (5) and (6), 36, 37 and 38.',
    strengths: ['Direct answer in the first sentence', 'Correct basis: Article 26 and lex loci celebrationis'],
    improvements: ['Cite the exceptions completely, including Article 36 (psychological incapacity)'],
  },
  {
    code: 'PIL-102', topic: 'Contracts',
    question: 'A Philippine company and a Singapore company signed a supply contract in Makati that says "this contract is governed by the laws of Singapore." '
      + 'A dispute is filed in a Makati court, but neither party presents any proof of Singapore law. What law should the court apply? Explain.',
    guided: 'The court should apply Philippine law.\n\nThe parties may choose the law that governs their contract (lex loci voluntatis; Article 1306, Civil Code), so Singapore law would normally apply. '
      + 'But foreign law must be pleaded and proved as a fact. When it is not proved, the court presumes that it is the same as Philippine law (processual presumption).\n\n'
      + 'Here, neither party proved Singapore law, so the court will presume it is the same as Philippine law.\n\nTherefore, the court should apply Philippine law.',
    rubric: { conclusion: 'Philippine law, under the processual presumption.', alternatives: [], notes: '',
      key_points: [
        { part: 'answer', point: 'Philippine law applies', weight: 15 },
        { part: 'basis', point: 'Parties may choose the governing law (lex loci voluntatis, Art. 1306)', weight: 20 },
        { part: 'basis', point: 'Foreign law must be pleaded and proved; if not, processual presumption', weight: 30 },
        { part: 'application', point: 'No one proved Singapore law, so it is presumed the same as Philippine law', weight: 20 },
        { part: 'conclusion', point: 'Concludes that Philippine law applies', weight: 15 },
      ] },
    answer: 'The court should apply Philippine law.\n\nThe parties may agree on the law that governs their contract under Article 1306 of the Civil Code. '
      + 'However, foreign law is a question of fact that must be proved; if it is not, it is presumed to be the same as ours under the doctrine of processual presumption.\n\n'
      + 'Since no one proved Singapore law, the court will treat it as the same as Philippine law.\n\nTherefore, Philippine law applies.',
    judged: [
      ['full', 'The court should apply Philippine law.', 'Correct answer, stated first.'],
      ['full', 'The parties may agree on the law that governs their contract under Article 1306', 'Correct basis for the choice of law.'],
      ['full', 'it is presumed to be the same as ours under the doctrine of processual presumption', 'You named the doctrine and explained it.'],
      ['full', 'Since no one proved Singapore law…', 'Good application to the facts.'],
      ['full', 'Therefore, Philippine law applies.', 'Clear conclusion.'],
    ],
    feedback: 'Excellent. Your answer is complete and follows ALAC: answer, legal basis, application and conclusion are all there.',
    strengths: ['Named the processual presumption', 'Short and complete'], improvements: ['You could mention lex loci voluntatis by name'],
  },
];

const MORE = [
  ['PIL-103', 'Nationality', 'Juan was born in Manila in 1990 to a Filipina mother and a Chinese father. Is he a natural-born Filipino citizen? Explain.',
    'Yes. Under Article IV, Section 1 (2) of the 1987 Constitution, those whose fathers or mothers are citizens of the Philippines are Filipino citizens, and under Section 2 they are natural-born because they need not do anything to acquire or perfect their citizenship. Juan was born in 1990, after the 1987 Constitution took effect, to a Filipina mother. Therefore he is a natural-born Filipino citizen; he does not need to elect citizenship.'],
  ['PIL-104', 'Succession', 'A Turkish national died leaving land in Cebu. His children disagree on which law decides how much each of them inherits. Which law applies? Explain.',
    'Turkish law. Under Article 16, second paragraph, of the Civil Code, the order of succession, the amount of successional rights and the intrinsic validity of testamentary provisions are governed by the national law of the decedent, whatever the nature of the property and wherever it is found. The decedent was a Turkish national. Therefore Turkish law decides the shares of his children, even for the land in Cebu.'],
  ['PIL-105', 'Divorce', 'Ana, a Filipina, married Mark, an American. Mark later obtained a valid divorce in Nevada that allows him to remarry. May Ana remarry in the Philippines? Explain.',
    'Yes. Under Article 26, second paragraph, of the Family Code, when a marriage between a Filipino and a foreigner is validly celebrated and a divorce is validly obtained abroad capacitating the foreign spouse to remarry, the Filipino spouse shall likewise have capacity to remarry. Mark is a foreigner and obtained a valid divorce that allows him to remarry. Therefore Ana may remarry, after the divorce is recognized by a Philippine court.'],
  ['PIL-106', 'Torts', 'A Filipino tourist was hit by a negligent driver in Singapore. He sues in Manila. Which law governs the liability of the driver? Explain.',
    'Singapore law, as a rule. Liability for torts is generally governed by the law of the place where the tort was committed (lex loci delicti commissi); the Supreme Court has also applied the State of the most significant relationship. The accident happened in Singapore, which also has the most significant relationship to it. Therefore Singapore law governs, if it is pleaded and proved.'],
  ['PIL-107', 'Jurisdiction', 'Two Korean companies sue each other in Makati over a contract signed and to be performed in Seoul. May the court refuse to hear the case? Explain.',
    'Yes. Under the principle of forum non conveniens, a Philippine court may, in its discretion, decline jurisdiction when it is not a convenient forum, for example when the parties, the witnesses and the evidence are abroad. The parties are Korean and the contract was signed and to be performed in Seoul. Therefore the court may refuse to hear the case, stating its reasons.'],
  ['PIL-108', 'Capacity', 'A 17-year-old Filipino signs a contract to buy a car while studying in Japan, where 17-year-olds may sign such contracts. Is he capacitated? Explain.',
    'No. Under Article 15 of the Civil Code, laws relating to family rights and duties, status, condition and legal capacity of persons are binding upon citizens of the Philippines even though living abroad (nationality principle). Under Philippine law, he is a minor at 17. Therefore he lacked capacity to enter into the contract, and the contract is voidable.'],
];

module.exports = { Q, MORE };
