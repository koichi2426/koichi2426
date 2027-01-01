// Languages (by bytes) and technologies (by number of repositories) across the user's own repositories.
// Only aggregated names leave this file: workflow logs are public, so never print repository names.
const SKIP_LANGUAGES = new Set(['TeX', 'Less', 'QMake', 'Lex', 'Gnuplot', 'Jupyter Notebook']);
const MANIFEST = /(^|\/)(package\.json|requirements[\w-]*\.txt|pyproject\.toml|go\.mod|pubspec\.yaml|(docker-)?compose\.ya?ml|ProjectVersion\.txt)$/;
// [label, pattern for a dependency name or manifest text]
const NODE = { 'Next.js': /^next$/, React: /^react$/, 'Three.js': /^three$/, 'Tailwind CSS': /^tailwindcss$/, Electron: /^electron$/, Remotion: /^remotion$/, Expo: /^expo$/, 'React Native': /^react-native$/, 'Vue.js': /^vue$/, Svelte: /^svelte$/, Hono: /^hono$/, Express: /^express$/, NestJS: /^@nestjs\/core$/, Prisma: /^@?prisma(\/client)?$/, Supabase: /^@supabase\//, Firebase: /^firebase(-admin)?$/, Vite: /^vite$/, Playwright: /playwright/ };
const PYTHON = { FastAPI: /^fastapi\b/mi, Django: /^django\b/mi, Flask: /^flask\b/mi, PyTorch: /^torch\b/mi, TensorFlow: /^tensorflow\b/mi, Transformers: /^transformers\b/mi, LangChain: /^langchain/mi, SQLAlchemy: /^sqlalchemy\b/mi, OpenCV: /^opencv/mi, Celery: /^celery\b/mi };
const COMPOSE = { PostgreSQL: /image:.*(postgres|pgvector)/i, Redis: /image:.*(redis|valkey)/i, MySQL: /image:.*mysql/i, MongoDB: /image:.*mongo/i, Nginx: /image:.*nginx/i };

export async function fetchStack(gql, user) {
  const { user: { repositories: { nodes } } } = await gql(`query($u:String!){user(login:$u){repositories(first:100,ownerAffiliations:OWNER,isFork:false,orderBy:{field:PUSHED_AT,direction:DESC}){nodes{
    id languages(first:30,orderBy:{field:SIZE,direction:DESC}){edges{size node{name color}}}
    object(expression:"HEAD:"){... on Tree{entries{name type oid object{... on Tree{entries{name type oid}}}}}}}}}}`, { u: user });

  const bytes = new Map(), colors = {}, tech = new Map();
  for (const repo of nodes) {
    const found = new Set(), langs = new Set(repo.languages.edges.map(e => e.node.name));
    for (const { size, node } of repo.languages.edges) {
      if (SKIP_LANGUAGES.has(node.name)) continue;
      bytes.set(node.name, (bytes.get(node.name) ?? 0) + size); colors[node.name] = node.color ?? '#8b949e';
    }
    if (langs.has('Dockerfile')) found.add('Docker');
    if (langs.has('HCL')) found.add('Terraform');
    const files = (repo.object?.entries ?? []).flatMap(e => e.type === 'blob' ? [e] : (e.object?.entries ?? []).filter(x => x.type === 'blob').map(x => ({ ...x, name: `${e.name}/${x.name}` })))
      .filter(f => MANIFEST.test(f.name));
    if (files.length) {
      const q = files.map((f, i) => `f${i}:object(oid:"${f.oid}"){... on Blob{text}}`).join(' ');
      const { node } = await gql(`query($id:ID!){node(id:$id){... on Repository{${q}}}}`, { id: repo.id });
      files.forEach((f, i) => {
        const text = node[`f${i}`]?.text ?? '';
        if (f.name.endsWith('package.json')) {
          let deps = []; try { const p = JSON.parse(text); deps = Object.keys({ ...p.dependencies, ...p.devDependencies }); } catch { /* malformed manifest */ }
          for (const [k, re] of Object.entries(NODE)) if (deps.some(d => re.test(d))) found.add(k);
        } else if (/requirements|pyproject/.test(f.name)) {
          const lines = text.replace(/^[\s"']+/gm, '');
          for (const [k, re] of Object.entries(PYTHON)) if (re.test(lines)) found.add(k);
        } else if (/compose/.test(f.name)) {
          for (const [k, re] of Object.entries(COMPOSE)) if (re.test(text)) found.add(k);
        } else if (f.name.endsWith('go.mod')) { if (/gin-gonic\/gin/.test(text)) found.add('Gin'); }
        else if (f.name.endsWith('pubspec.yaml')) found.add('Flutter');
        else if (f.name.endsWith('ProjectVersion.txt')) found.add('Unity');
      });
    }
    for (const t of found) tech.set(t, (tech.get(t) ?? 0) + 1);
  }
  const total = [...bytes.values()].reduce((a, b) => a + b, 0) || 1;
  const rank = m => [...m].sort((a, b) => b[1] - a[1]);
  return {
    repositories: nodes.length,
    languages: rank(bytes).map(([name, n]) => ({ name, color: colors[name], share: n / total })),
    tech: rank(tech).map(([name, repos]) => ({ name, repos })), // ties keep the most recently pushed first
  };
}
