<!-- A native label makes the whole row a target for its switch. -->
<script lang="ts">
  import ListItem from "$lib/ui/ListItem.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  interface Props {
    icon: string;
    label: string;
    description: string;
    checked: boolean;
    disabled?: boolean;
    onchange: (enabled: boolean) => void;
  }
  let { icon, label, description, checked, disabled = false, onchange }: Props = $props();
  const id = $props.id();
</script>

<ListItem {disabled} class="preference">
  {#snippet leading()}<Icon name={icon} />{/snippet}
  <label for={id}>{label}</label>
  {#snippet supporting()}<span id="{id}-help">{description}</span>{/snippet}
  {#snippet trailing()}
    <Switch {id} {checked} {disabled} aria-label={label} aria-describedby="{id}-help" {onchange} />
  {/snippet}
</ListItem>

<style>
  :global(.preference) {
    position: relative;
  }
  label::after {
    content: "";
    position: absolute;
    inset: 0;
    cursor: pointer;
  }
  :global(.preference[aria-disabled="true"]) label::after {
    cursor: not-allowed;
  }
</style>
