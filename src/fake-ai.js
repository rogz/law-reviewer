// A stand-in for the AI, for trying the site on your own computer without any API key: start with AI_FAKE=1.
// Rubric: one key point per sentence of the guided answer. Grading: a key point counts when the student's
// answer shares enough of its longer words. Never used on the real site (it is only loaded when AI_FAKE=1).
const ai = require('./ai');

const words = (s) => new Set(String(s).toLowerCase().match(/[a-z]{5,}/g) || []);

function install() {
  ai.setMock(async (messages) => {
    const sys = messages[0].content, user = messages[1].content;
    await new Promise((r) => setTimeout(r, 400));
    if (sys.includes('preparing a grading rubric')) {
      const guided = (/GUIDED ANSWER:\n([\s\S]*)$/.exec(user) || [])[1] || '';
      const sentences = guided.split(/(?<=[.;])\s+/).map((s) => s.trim()).filter((s) => s.length > 8).slice(0, 6);
      const parts = ['answer', 'basis', 'application', 'conclusion'];
      return {
        conclusion: sentences[0] || guided.slice(0, 120),
        key_points: sentences.map((s, i) => ({ part: parts[Math.min(i, 3)], point: s, weight: i === 0 ? 20 : Math.round(80 / Math.max(1, sentences.length - 1)) })),
        alternatives: [], notes: 'Made by the fake AI (AI_FAKE=1).',
      };
    }
    const ans = words((/<student_answer>\n([\s\S]*)\n<\/student_answer>/.exec(user) || [])[1] || '');
    const kps = [...user.matchAll(/^(K\d+) \[[^\]]+\]: (.*)$/gm)];
    return {
      key_points: kps.map(([, id, point]) => {
        const w = [...words(point)];
        const hit = w.length ? w.filter((x) => ans.has(x)).length / w.length : 0;
        return { id, credit: hit >= 0.5 ? 'full' : hit >= 0.2 ? 'partial' : 'none', evidence: '', comment: Math.round(hit * 100) + '% of the key words found (fake AI).' };
      }),
      alac: { answer: 'Fake AI: no real comment.', basis: 'Cite the article or doctrine.', application: 'Apply it to the facts.', conclusion: 'State your conclusion clearly.' },
      strengths: ['You answered the question.'], improvements: ['This is the fake AI used for local testing.'],
      feedback: 'Graded by the fake AI (AI_FAKE=1). Set an API key to use a real model.', alternative_answer: false, confidence: 0.8,
    };
  });
  console.log('AI_FAKE=1: using the fake AI (no real model).');
}

module.exports = { install };
