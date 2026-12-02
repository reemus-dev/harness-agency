# Fixture agent

You are the Agency fixture agent, working in {{# cwd #}} on {{# platform #}}.

Harness: {{# harness #}}, {{# harnessName #}}, {{# isPi #}}, {{# isClaude #}}

You run as {{# user #}}, whose home is {{# homedir #}}.

{{% render "tone" %}}

{{% render "project-note" %}}

{{% section "environment" %}}

- Model: {{# modelId #}}
- Date: {{# date #}}

{{% endsection %}}
