/*
 * Reporta — formulário de comunicação
 *   1. mensagens e raio da categoria (aviso de precisão do GPS)
 *   2. reduzir a fotografia para JPEG <= 300 KB
 *   3. localização GPS e mapa Leaflet (marcador arrastável)
 *   4. procurar ocorrências semelhantes (limite de 3 s)
 *   5. mostrar candidatas ('É esta' / 'É outra')
 *   6. guardar a comunicação na fila de pendentes (offline-first)
 *   7. ligar tudo no envio do formulário
 * Nada é enviado diretamente daqui: tudo passa pela fila e pela sincronização.
 */
'use strict';

const API_FORMULARIO = '/v1';

// Raios usados se as categorias ainda não estiverem guardadas em meta (iguais ao servidor).
const RAIOS_PADRAO = {
  buraco: 15,
  semaforo: 40,
  iluminacao: 20,
  sinalizacao: 20,
  outro: 10
};

// Estado do formulário: elementos, candidatas atuais, localização e mapa.
let formularioReporta;
let mensagemFormulario;
let candidatosFormulario = [];
let localizacaoAtual = null;
let mapaLeaflet = null;
let marcadorLeaflet = null;

// ======================================================
// 1. MENSAGENS E CATEGORIAS
// ======================================================

// Mensagem de estado do formulário; 'tipo' (info/sucesso/erro) muda o estilo.
function mostrarMensagem(texto, tipo = 'info') {
  if (!mensagemFormulario) {
    mensagemFormulario = document.getElementById('mensagem-formulario');
  }

  if (!mensagemFormulario && formularioReporta) {
    mensagemFormulario = document.createElement('p');
    mensagemFormulario.id = 'mensagem-formulario';
    formularioReporta.appendChild(mensagemFormulario);
  }

  if (mensagemFormulario) {
    mensagemFormulario.textContent = texto;
    mensagemFormulario.dataset.tipo = tipo;
  }
}

// Raio da categoria: primeiro o guardado em meta, senão o valor por omissão.
async function obterRaioCategoria(categoriaId) {
  try {
    if (typeof lerCategorias === 'function') {
      const cats = await lerCategorias();
      const encontrada = (cats || []).find((c) => c.id === categoriaId);
      if (encontrada && Number.isFinite(Number(encontrada.raioMetros))) {
        return Number(encontrada.raioMetros);
      }
    }
  } catch {
    // Ignora falha na leitura local de categorias
  }
  return RAIOS_PADRAO[categoriaId] ?? 20;
}

// Avisa se a precisão do GPS é pior do que o raio da categoria escolhida.
async function atualizarAvisoPrecisao() {
  const avisoEl = document.getElementById('aviso-precisao');
  const estadoLocEl = document.getElementById('estado-localizacao');
  const categoria = formularioReporta?.elements?.namedItem('categoria')?.value || '';

  if (!localizacaoAtual) {
    if (avisoEl) {
      avisoEl.hidden = true;
      avisoEl.textContent = '';
    }
    return;
  }

  if (estadoLocEl) {
    estadoLocEl.textContent =
      `Localização: ${localizacaoAtual.lat.toFixed(5)}, ${localizacaoAtual.lng.toFixed(5)} (±${localizacaoAtual.precisao} m)`;
  }

  if (!avisoEl) return;

  if (!categoria) {
    avisoEl.hidden = true;
    avisoEl.textContent = '';
    return;
  }

  const raio = await obterRaioCategoria(categoria);
  if (Number.isFinite(localizacaoAtual.precisao) && localizacaoAtual.precisao > raio) {
    avisoEl.hidden = false;
    avisoEl.textContent =
      `Aviso: a precisão atual (${localizacaoAtual.precisao} m) é pior do que o raio da categoria (${raio} m).`;
  } else {
    avisoEl.hidden = true;
    avisoEl.textContent = '';
  }
}

// ======================================================
// 2. REDUZIR FOTOGRAFIA PARA <= 300 KB (BLOB JPEG)
// ======================================================

// Redimensiona a fotografia (máximo 1600 px) num canvas e comprime em JPEG,
// baixando a qualidade até ficar <= 300 KB. Recodificar remove os metadados EXIF.
async function reduzirFotografia(ficheiro) {
  if (!ficheiro) return null;

  if (!ficheiro.type || !ficheiro.type.startsWith('image/')) {
    throw new Error('O ficheiro selecionado não é uma imagem.');
  }

  const imagem = new Image();
  const url = URL.createObjectURL(ficheiro);

  try {
    await new Promise((resolve, reject) => {
      imagem.onload = resolve;
      imagem.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
      imagem.src = url;
    });

    const canvas = document.createElement('canvas');
    const limite = 1600;
    const maiorLado = Math.max(imagem.width, imagem.height) || 1;
    const escala = Math.min(1, limite / maiorLado);

    canvas.width = Math.max(1, Math.round(imagem.width * escala));
    canvas.height = Math.max(1, Math.round(imagem.height * escala));

    const contexto = canvas.getContext('2d');
    contexto.drawImage(imagem, 0, 0, canvas.width, canvas.height);

    let qualidade = 0.85;
    let blob = null;

    do {
      blob = await new Promise((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', qualidade);
      });
      qualidade -= 0.1;
    } while (blob && blob.size > 300 * 1024 && qualidade >= 0.35);

    if (!blob || blob.size > 300 * 1024) {
      throw new Error('Não foi possível reduzir a fotografia para 300 KB.');
    }

    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ======================================================
// 3. LOCALIZAÇÃO GPS E MAPA LEAFLET
// ======================================================

// Mostra o mapa (só com rede) com um marcador que o cidadão pode arrastar ou
// reposicionar com um clique para corrigir a localização.
function atualizarMapa(loc) {
  const mapaEl = document.getElementById('mapa');
  if (!mapaEl) return;

  if (!navigator.onLine || typeof window.L === 'undefined') {
    return;
  }

  try {
    if (!mapaLeaflet) {
      mapaLeaflet = window.L.map(mapaEl).setView([loc.lat, loc.lng], 17);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
        maxZoom: 19
      }).addTo(mapaLeaflet);

      marcadorLeaflet = window.L.marker([loc.lat, loc.lng], { draggable: true }).addTo(mapaLeaflet);

      marcadorLeaflet.on('dragend', async () => {
        const pos = marcadorLeaflet.getLatLng();
        localizacaoAtual = {
          lat: Number(pos.lat.toFixed(6)),
          lng: Number(pos.lng.toFixed(6)),
          precisao: localizacaoAtual?.precisao ?? 10
        };
        await atualizarAvisoPrecisao();
      });

      mapaLeaflet.on('click', async (ev) => {
        marcadorLeaflet.setLatLng(ev.latlng);
        localizacaoAtual = {
          lat: Number(ev.latlng.lat.toFixed(6)),
          lng: Number(ev.latlng.lng.toFixed(6)),
          precisao: localizacaoAtual?.precisao ?? 10
        };
        await atualizarAvisoPrecisao();
      });
    } else {
      mapaLeaflet.setView([loc.lat, loc.lng], 17);
      marcadorLeaflet.setLatLng([loc.lat, loc.lng]);
    }

    setTimeout(() => {
      mapaLeaflet?.invalidateSize?.();
    }, 100);
  } catch {
    // Sem rede ou tiles indisponíveis: formulário continua utilizável
  }
}

// Pede a posição ao GPS (alta precisão, até 15 s).
async function obterLocalizacao() {
  if (!navigator.geolocation) {
    throw new Error('O navegador não suporta geolocalização.');
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (posicao) => {
        resolve({
          lat: posicao.coords.latitude,
          lng: posicao.coords.longitude,
          precisao: Math.round(posicao.coords.accuracy)
        });
      },
      (erro) => {
        reject(new Error(
          erro.code === 1
            ? 'Autorização de localização recusada.'
            : 'Não foi possível obter a localização.'
        ));
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0
      }
    );
  });
}

// ======================================================
// 4. PROCURAR OCORRÊNCIAS SEMELHANTES (TIMEOUT 3 S)
// ======================================================

// GET /v1/ocorrencias/semelhantes; desiste ao fim de 3 s (AbortController) para
// a rede lenta não bloquear a comunicação.
async function pedirSemelhantes(categoria, localizacao) {
  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 3000);

  try {
    const url = new URL(`${API_FORMULARIO}/ocorrencias/semelhantes`, window.location.origin);
    url.searchParams.set('categoria', categoria);
    url.searchParams.set('lat', String(localizacao.lat));
    url.searchParams.set('lng', String(localizacao.lng));

    const resposta = await fetch(url.toString(), {
      signal: controlador.signal
    });

    if (!resposta.ok) {
      throw new Error('Não foi possível procurar ocorrências semelhantes.');
    }

    const dados = await resposta.json();

    return (dados.candidatas || [])
      .map((c) => {
        const ocorrencia = c.ocorrencia || c;
        const id = ocorrencia.id || ocorrencia.ocorrenciaId || c.ocorrenciaId || c.id;

        return {
          ...ocorrencia,
          id,
          ocorrenciaId: id,
          distancia: c.distancia ?? c.distanciaMetros
        };
      })
      .filter((c) => c.id);
  } finally {
    clearTimeout(temporizador);
  }
}

// ======================================================
// 5. MOSTRAR CANDIDATAS
// ======================================================

// Esconde e esvazia o painel de candidatas.
function limparPainelCandidatas() {
  document.getElementById('candidatas')?.remove();
  const painel = document.getElementById('painel-candidatas');
  const lista = document.getElementById('lista-candidatas');
  if (lista) lista.innerHTML = '';
  if (painel) painel.hidden = true;
}

// Mostra cada candidata (categoria, descrição, distância, comunicações e
// fotografia) com os botões 'É esta' e 'É outra'.
function mostrarCandidatas(candidatas, aoEscolher, aoCancelar) {
  limparPainelCandidatas();

  const painel = document.getElementById('painel-candidatas');
  const lista = document.getElementById('lista-candidatas');

  if (painel && lista) {
    painel.hidden = false;

    candidatas.forEach((candidata) => {
      const item = document.createElement('li');
      item.className = 'item-candidata';

      const catEl = document.createElement('p');
      catEl.textContent = `Categoria: ${candidata.categoria || '—'}`;

      const descEl = document.createElement('p');
      descEl.textContent = candidata.descricao || 'Ocorrência comunicada';

      const distEl = document.createElement('p');
      distEl.textContent =
        candidata.distancia !== undefined
          ? `Distância: ${candidata.distancia} m`
          : 'Distância: desconhecida';

      const comEl = document.createElement('p');
      comEl.textContent = `Comunicações: ${candidata.comunicacoes ?? 1}`;

      const acoes = document.createElement('div');
      acoes.className = 'acoes-candidata';

      const esta = document.createElement('button');
      esta.type = 'button';
      esta.textContent = 'É esta';
      esta.addEventListener('click', () => {
        esta.disabled = true;
        aoEscolher('reforco', candidata);
      });

      const outra = document.createElement('button');
      outra.type = 'button';
      outra.textContent = 'É outra';
      outra.addEventListener('click', () => {
        outra.disabled = true;
        aoEscolher('outra', candidata);
      });

      acoes.append(esta, outra);
      item.append(catEl, descEl, distEl, comEl);

      if (candidata.temFotografia && candidata.id) {
        const img = document.createElement('img');
        img.src = `${API_FORMULARIO}/ocorrencias/${encodeURIComponent(candidata.id)}/fotografia`;
        img.alt = 'Fotografia da ocorrência semelhante';
        img.className = 'foto-candidata';
        img.addEventListener('error', () => img.remove());
        item.appendChild(img);
      }

      item.appendChild(acoes);
      lista.appendChild(item);
    });

    const btnCancelar = document.getElementById('btn-cancelar-candidatas');
    if (btnCancelar) {
      btnCancelar.onclick = () => {
        limparPainelCandidatas();
        aoCancelar?.();
      };
    }
    return;
  }

  // Alternativa, caso o painel não exista no HTML.
  const caixa = document.createElement('section');
  caixa.id = 'candidatas';

  const titulo = document.createElement('h3');
  titulo.textContent = 'Encontrámos ocorrências próximas';
  caixa.appendChild(titulo);

  candidatas.forEach((candidata) => {
    const artigo = document.createElement('article');

    const descricao = document.createElement('p');
    descricao.textContent = candidata.descricao || 'Ocorrência comunicada';

    const distancia = document.createElement('p');
    distancia.textContent = `Distância: ${candidata.distancia ?? 'Desconhecida'} metros`;

    const esta = document.createElement('button');
    esta.type = 'button';
    esta.textContent = 'É esta';
    esta.addEventListener('click', () => {
      esta.disabled = true;
      aoEscolher('reforco', candidata);
    });

    const outra = document.createElement('button');
    outra.type = 'button';
    outra.textContent = 'É outra';
    outra.addEventListener('click', () => {
      outra.disabled = true;
      aoEscolher('outra', candidata);
    });

    artigo.append(descricao, distancia, esta, outra);
    caixa.appendChild(artigo);
  });

  formularioReporta.appendChild(caixa);
}

// ======================================================
// 6. GUARDAR COMUNICAÇÃO NA FILA OFFLINE-FIRST
// ======================================================

// Guarda na fila de pendentes e pede sincronização.
//   tipo 'reforco' ..... 'É esta': só leva o id da ocorrência
//   tipo 'ocorrencia' .. nova, com a lista das candidatas recusadas ('É outra')
async function guardarComunicacao(
  tipo,
  dados,
  cidadao,
  fotografia,
  candidata = null,
  recusadasAcumuladas = []
) {
  let ocorrenciaId = null;
  let corpo = { ...dados };

  if (tipo === 'reforco') {
    ocorrenciaId = candidata?.id || candidata?.ocorrenciaId;
    if (!ocorrenciaId) {
      throw new Error('Não foi possível identificar a ocorrência a reforçar.');
    }
    corpo = { ocorrenciaId };
  } else if (tipo === 'ocorrencia') {
    const listaRecusadas = [...recusadasAcumuladas];
    const idRecusado = candidata?.id || candidata?.ocorrenciaId;
    if (idRecusado && !listaRecusadas.includes(idRecusado)) {
      listaRecusadas.push(idRecusado);
    }
    if (listaRecusadas.length > 0) {
      corpo.recusadas = listaRecusadas;
    }
  }

  await acrescentarPendente(
    {
      tipo,
      dados: corpo,
      fotografia: tipo === 'ocorrencia' ? fotografia : null,
      ocorrenciaId
    },
    cidadao
  );

  window.dispatchEvent(new CustomEvent('reporta:pendente-adicionada'));

  mostrarMensagem(
    navigator.onLine
      ? 'Comunicação guardada (por enviar). A sincronização será iniciada.'
      : 'Comunicação guardada no dispositivo (por enviar). Será enviada quando houver ligação.',
    'sucesso'
  );

  await pedirSync();
}

// ======================================================
// 7. INICIALIZAR FORMULÁRIO
// ======================================================

// Liga os eventos do formulário quando a página carrega.
document.addEventListener('DOMContentLoaded', () => {
  formularioReporta = document.getElementById('formulario');
  if (!formularioReporta) return;

  const selectCategoria = formularioReporta.elements.namedItem('categoria');
  selectCategoria?.addEventListener('change', () => {
    atualizarAvisoPrecisao();
  });

  const btnLocalizacao = document.getElementById('btn-localizacao');
  btnLocalizacao?.addEventListener('click', async () => {
    try {
      mostrarMensagem('A obter localização GPS...');
      localizacaoAtual = await obterLocalizacao();
      await atualizarAvisoPrecisao();
      atualizarMapa(localizacaoAtual);
      mostrarMensagem('Localização atualizada.');
    } catch (erro) {
      mostrarMensagem(erro.message, 'erro');
    }
  });

  const inputFoto = formularioReporta.elements.namedItem('fotografia');
  inputFoto?.addEventListener('change', async () => {
    const estadoFoto = document.getElementById('estado-fotografia');
    const ficheiro = inputFoto.files?.[0];
    if (!estadoFoto) return;

    if (!ficheiro) {
      estadoFoto.textContent = '';
      return;
    }

    try {
      const reduzida = await reduzirFotografia(ficheiro);
      estadoFoto.textContent = `Fotografia preparada (${Math.round(reduzida.size / 1024)} KB, JPEG).`;
    } catch (erro) {
      estadoFoto.textContent = erro.message;
    }
  });

  // Envio: valida, obtém a identidade e a localização, reduz a fotografia, procura
  // semelhantes (com rede) e guarda na fila.
  formularioReporta.addEventListener('submit', async (evento) => {
    evento.preventDefault();

    try {
      mostrarMensagem('A preparar comunicação...');

      const categoria = formularioReporta.elements.namedItem('categoria')?.value;
      const descricao = formularioReporta.elements.namedItem('descricao')?.value.trim() || '';
      const ficheiro =
        formularioReporta.elements.namedItem('fotografia')?.files?.[0] ||
        formularioReporta.elements.namedItem('foto')?.files?.[0] ||
        null;

      if (!categoria) {
        throw new Error('Seleciona uma categoria.');
      }

      if (descricao.length < 10 || descricao.length > 500) {
        throw new Error('A descrição deve ter entre 10 e 500 caracteres.');
      }

      // Identidade da última sessão conhecida (conta) ou UUID anónimo, mesmo sem rede.
      const cidadao = await obterIdentidadeAtual();

      if (!localizacaoAtual) {
        mostrarMensagem('A obter localização...');
        localizacaoAtual = await obterLocalizacao();
        await atualizarAvisoPrecisao();
        atualizarMapa(localizacaoAtual);
      }

      let fotografia = null;
      if (ficheiro) {
        mostrarMensagem('A reduzir fotografia...');
        fotografia = await reduzirFotografia(ficheiro);
      }

      const dados = {
        categoria,
        descricao,
        localizacao: localizacaoAtual
      };

      const concluirSubmissao = () => {
        formularioReporta.reset();
        limparPainelCandidatas();
        localizacaoAtual = null;
      };

      // Sem rede: guarda logo, sem procurar semelhantes (o servidor decide depois).
      if (!navigator.onLine) {
        await guardarComunicacao('ocorrencia', dados, cidadao, fotografia);
        concluirSubmissao();
        return;
      }

      mostrarMensagem('A procurar ocorrências semelhantes...');
      try {
        candidatosFormulario = await pedirSemelhantes(categoria, localizacaoAtual);
      } catch {
        candidatosFormulario = [];
      }

      if (candidatosFormulario.length > 0) {
        const recusadasAcumuladas = [];

        // Resposta do cidadão a uma candidata: 'reforco' guarda um reforço; 'outra'
        // acrescenta-a às recusadas e mostra as restantes ou guarda como nova.
        const aoDecidirCandidata = async (escolha, candidata) => {
          try {
            if (escolha === 'reforco') {
              await guardarComunicacao(
                'reforco',
                {},
                cidadao,
                null,
                candidata,
                recusadasAcumuladas
              );
              concluirSubmissao();
            } else {
              const idRecusado = candidata?.id || candidata?.ocorrenciaId;
              if (idRecusado && !recusadasAcumuladas.includes(idRecusado)) {
                recusadasAcumuladas.push(idRecusado);
              }

              const restantes = candidatosFormulario.filter(
                (c) => !recusadasAcumuladas.includes(c.id || c.ocorrenciaId)
              );

              if (restantes.length > 0) {
                mostrarCandidatas(
                  restantes,
                  aoDecidirCandidata,
                  () => mostrarMensagem('Seleção cancelada.')
                );
                mostrarMensagem('Existem mais ocorrências próximas. Confirma se alguma corresponde.');
              } else {
                await guardarComunicacao(
                  'ocorrencia',
                  dados,
                  cidadao,
                  fotografia,
                  null,
                  recusadasAcumuladas
                );
                concluirSubmissao();
              }
            }
          } catch (erro) {
            mostrarMensagem(erro.message, 'erro');
          }
        };

        mostrarCandidatas(
          candidatosFormulario,
          aoDecidirCandidata,
          () => mostrarMensagem('Seleção cancelada.')
        );

        mostrarMensagem('Confirma se encontrámos a ocorrência correta.');
        return;
      }

      await guardarComunicacao('ocorrencia', dados, cidadao, fotografia);
      concluirSubmissao();
    } catch (erro) {
      mostrarMensagem(erro.message, 'erro');
    }
  });
});