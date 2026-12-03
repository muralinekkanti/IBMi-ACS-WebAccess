# ==============================================================================
# Main Terraform Definition for Linux Web Console Gateway on PowerVS
# ==============================================================================

# Target IBM Cloud Resource Group
data "ibm_resource_group" "rg" {
  name = var.resource_group_name
}

# Local rendered Cloud-Init script using Terraform's built-in templatefile()
# Note: The modular V2 Node.js gateway (gateway/) is deployed via ./deploy_gateway.sh
# after VM provisioning so pi_user_data stays well below PowerVS's 64 KB limit.
locals {
  user_data_rendered = templatefile("${path.module}/cloud-init.sh", {
    ibmi_ip                = var.ibmi_target_ip
    install_acs            = var.install_acs
    install_vscode         = var.install_vscode
    install_browser        = var.install_browser
    gateway_admin_user     = var.gateway_admin_user
    gateway_admin_password = var.gateway_admin_password
  })
}

# Optional: Register a local SSH public key in the PowerVS workspace when ssh_public_key_path is provided
resource "ibm_pi_key" "gateway_ssh_key" {
  count                = var.ssh_public_key_path != "" ? 1 : 0
  pi_cloud_instance_id = var.power_workspace_guid
  pi_key_name          = var.ssh_key_name
  pi_ssh_key           = trimspace(file(pathexpand(var.ssh_public_key_path)))
}

# PowerVS Virtual Server Instance (Linux Gateway)
resource "ibm_pi_instance" "linux_gateway" {
  pi_cloud_instance_id = var.power_workspace_guid
  pi_instance_name     = var.vm_name
  pi_image_id          = var.image_id
  pi_sys_type          = var.sys_type
  pi_processors        = var.processors
  pi_proc_type         = var.proc_type
  pi_memory            = var.memory
  pi_storage_type      = var.storage_tier
  pi_storage_pool      = var.storage_pool
  pi_key_pair_name     = var.ssh_public_key_path != "" ? ibm_pi_key.gateway_ssh_key[0].pi_key_name : var.ssh_key_name

  # Dual NICs: Public for Web Browser access, Private for internal IBM i access
  pi_network {
    network_id = var.public_network_id
  }

  pi_network {
    network_id = var.private_network_id
  }

  pi_user_data = base64encode(local.user_data_rendered)
}
