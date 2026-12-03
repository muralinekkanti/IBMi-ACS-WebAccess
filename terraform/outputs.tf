output "instance_id" {
  description = "The ID of the provisioned Linux Gateway LPAR"
  value       = ibm_pi_instance.linux_gateway.instance_id
}

output "instance_status" {
  description = "Status of the Linux Gateway LPAR"
  value       = ibm_pi_instance.linux_gateway.status
}

output "private_ip" {
  description = "Private IP on the existing IBM i subnet"
  value       = try([for net in ibm_pi_instance.linux_gateway.pi_network : net.ip_address if try(net.external_ip, "") == ""][0], "")
}

output "public_ip" {
  description = "Public IP address of the Linux Gateway (empty when enable_public_ip = false)"
  value       = try([for net in ibm_pi_instance.linux_gateway.pi_network : net.external_ip if try(net.external_ip, "") != ""][0], "")
}

output "gateway_ip" {
  description = "Primary reachable IP for deploy_gateway.sh (public_ip if enabled, otherwise private_ip)"
  value = coalesce(
    try([for net in ibm_pi_instance.linux_gateway.pi_network : net.external_ip if try(net.external_ip, "") != ""][0], ""),
    try([for net in ibm_pi_instance.linux_gateway.pi_network : net.ip_address if try(net.external_ip, "") == ""][0], "")
  )
}

output "web_console_url" {
  description = "Browser-accessible URL for IBM i ACS Web Access"
  value = "https://${coalesce(
    try([for net in ibm_pi_instance.linux_gateway.pi_network : net.external_ip if try(net.external_ip, "") != ""][0], ""),
    try([for net in ibm_pi_instance.linux_gateway.pi_network : net.ip_address if try(net.external_ip, "") == ""][0], "")
  )}"
}

output "ssh_key_name" {
  description = "SSH key name attached to the PowerVS Linux Gateway LPAR"
  value       = var.ssh_public_key_path != "" ? ibm_pi_key.gateway_ssh_key[0].pi_key_name : var.ssh_key_name
}

output "ssh_private_key_path" {
  description = "Local SSH private key path used by deploy_gateway.sh"
  value       = var.ssh_private_key_path != "" ? pathexpand(var.ssh_private_key_path) : pathexpand("~/.ssh/${var.ssh_key_name}")
}
