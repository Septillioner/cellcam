use cellcam_cnc::CncPlugin;
use cellcam_engine::session::CamSession;
use cellcam_fanuc::FanucPlugin;
use cellcam_plugin::PluginHost;
use cellcam_welding::WeldingPlugin;

pub fn register_embedded(session: &mut CamSession, plugins: &mut PluginHost) {
    plugins.register_plugin(Box::new(FanucPlugin::new()), session);
    plugins.register_plugin(Box::new(CncPlugin::new()), session);
    plugins.register_plugin(Box::new(WeldingPlugin::new()), session);
}
