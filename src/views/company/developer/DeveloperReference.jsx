import { Link, Navigate, useParams } from 'react-router-dom';

function downloadSpec(contract, baseUrl) {
  const spec = { ...contract, servers: [{ url: baseUrl }] };
  const url = URL.createObjectURL(new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'drip-drop-openapi.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const exampleFor = operation => operation.responses[200].content['application/json'].example;
const curl = url => `curl -H "Authorization: Bearer $DRIP_DROP_API_KEY" "${url}"`;

export function DeveloperQuickstart({ baseUrl, keysPath, referencePath }) {
  return (
    <section aria-labelledby="quickstart-title" className="developer-panel">
      <h2 id="quickstart-title">Quickstart</h2>
      <ol className="developer-steps">
        <li><Link to={keysPath}>Create an API key</Link> with the <code>company:read</code> scope.</li>
        <li>Set <code>DRIP_DROP_API_KEY</code> in the environment where your integration runs.</li>
        <li>Run this request to verify which company the key belongs to.</li>
      </ol>
      <pre>{curl(`${baseUrl}/company`)}</pre>
      <Link className="developer-secondary" to={referencePath}>Browse the API reference</Link>
    </section>
  );
}

export default function DeveloperReference({ contract, baseUrl, referencePath }) {
  const { resource } = useParams();
  if (!resource) return (
    <section aria-labelledby="api-reference-title" className="developer-panel">
      <div className="developer-section-heading">
        <h2 id="api-reference-title">API Reference</h2>
        <button className="developer-secondary" type="button" onClick={() => downloadSpec(contract, baseUrl)}>Download OpenAPI</button>
      </div>
      <p>{contract.info.description}</p>
      <dl className="developer-fields">
        <div><dt>Base URL</dt><dd><code>{baseUrl}</code></dd></div>
        <div><dt>Authentication</dt><dd>Send the key in the <code>Authorization: Bearer</code> header.</dd></div>
        <div><dt>Pagination</dt><dd>Send <code>nextCursor</code> back as <code>cursor</code> until the response returns <code>null</code>. Keep the filters the same.</dd></div>
        <div><dt>HTTP errors</dt><dd>401 means the key is invalid. 403 means access is disabled or the scope is missing. For 429, wait for the <code>Retry-After</code> interval.</dd></div>
      </dl>
    </section>
  );

  const path = `/${resource}`;
  const operation = contract.paths[path]?.get;
  if (!operation) return <Navigate to={referencePath} replace />;
  const example = exampleFor(operation);
  const fields = Object.keys(Array.isArray(example.data) ? example.data[0] || {} : example);
  return (
    <article className="developer-reference" aria-labelledby="endpoint-title">
      <div className="developer-panel">
        <h2 id="endpoint-title">{operation['x-resource-title'] || resource.replaceAll('-', ' ')}</h2>
        <div><span className="developer-method">GET</span> <code>{path}</code></div>
        <p>{operation.summary}</p>
        {operation.description !== `Requires ${operation['x-required-scope']}.` && <p>{operation.description}</p>}
        <dl className="developer-fields">
          <div><dt>Required scope</dt><dd><code>{operation['x-required-scope']}</code></dd></div>
          {operation.parameters.map(({ name, description }) => (
            <div key={name}><dt><code>{name}</code></dt><dd>{description}</dd></div>
          ))}
          <div><dt>Response fields</dt><dd className="developer-field-names">{fields.map(field => <code key={field}>{field}</code>)}</dd></div>
        </dl>
      </div>
      <section className="developer-panel developer-examples" aria-labelledby="endpoint-examples">
        <h3 id="endpoint-examples">Request</h3>
        <pre>{curl(`${baseUrl}${path}`)}</pre>
        <h3>Example response</h3>
        <pre>{JSON.stringify(example, null, 2)}</pre>
      </section>
    </article>
  );
}
